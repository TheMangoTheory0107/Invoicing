import { prisma } from "@/lib/prisma";
import { toNumber } from "@/lib/format";
import { displayStatus } from "@/lib/status";

// One row per invoice — not a running bank-statement balance. "Balance" is always that
// invoice's own invoiced amount minus what's actually been settled against it, so it reads the
// same way the invoice detail page does: this invoice, this much owed. "Settled" is still the
// summed total, but `payments` carries the date/amount of each individual payment too — a part
// payment on one date followed by the balance on another shows as two separate lines rather
// than one lump figure.
export interface PartyInvoiceRow {
  invoiceId: string;
  invoiceNumber: string;
  invoiceType: "SALES" | "PURCHASE" | "COMMISSION";
  date: Date;
  fy: string;
  month: string;
  status: string;
  invoiced: number;
  settled: number;
  tdsAmount: number;
  balance: number;
  paymentCount: number;
  payments: { date: Date; amount: number }[];
}

export const TYPE_LABEL: Record<string, string> = {
  SALES: "Sales invoice",
  COMMISSION: "Commission invoice",
  PURCHASE: "Purchase bill",
};

// A single party's full statement, one row per invoice. For a CLIENT the outstanding total is
// a receivable (what they owe us); for a CREATOR it's a payable (what we owe them) — same
// arithmetic either way, only the label differs.
export async function fetchPartyLedger(partyId: string) {
  const party = await prisma.party.findUniqueOrThrow({ where: { id: partyId } });

  const invoices = await prisma.invoice.findMany({
    where: party.type === "CLIENT" ? { clientId: partyId } : { creatorId: partyId },
    include: { payments: true },
    orderBy: { date: "asc" },
  });

  const rows: PartyInvoiceRow[] = invoices.map((inv) => {
    const invoiceType = inv.type as "SALES" | "PURCHASE" | "COMMISSION";
    const invoiced = toNumber(inv.totalAmount);
    const settled = toNumber(inv.amountPaid) + toNumber(inv.tdsDeducted);
    const status = displayStatus(inv.status, inv.dueDate, settled, invoiced);
    return {
      invoiceId: inv.id,
      invoiceNumber: inv.number,
      invoiceType,
      date: inv.date,
      fy: inv.fy,
      month: inv.month,
      status,
      invoiced,
      settled,
      tdsAmount: toNumber(inv.tdsDeducted),
      // A cancelled invoice never owes anything, regardless of its original amount.
      balance: status === "CANCELLED" ? 0 : invoiced - settled,
      paymentCount: inv.payments.length,
      // Each payment's own contribution to "Settled" above — cash received plus any TDS
      // withheld on that same payment — so these lines add up to that total exactly, oldest
      // first (a part payment followed later by the balance shows both, in order).
      payments: [...inv.payments]
        .sort((a, b) => a.date.getTime() - b.date.getTime())
        .map((p) => ({ date: p.date, amount: toNumber(p.amount) + toNumber(p.tdsAmount) })),
    };
  });

  const totals = invoices
    .filter((inv) => inv.status !== "CANCELLED")
    .reduce(
      (acc, inv) => {
        acc.invoiced += toNumber(inv.totalAmount);
        acc.received += toNumber(inv.amountPaid);
        acc.tds += toNumber(inv.tdsDeducted);
        return acc;
      },
      { invoiced: 0, received: 0, tds: 0 }
    );
  const outstanding = totals.invoiced - totals.received - totals.tds;

  return { party, rows, totals, outstanding };
}

export interface PartyBalance {
  id: string;
  name: string;
  nickname: string | null;
  type: "CLIENT" | "CREATOR";
  invoiced: number;
  outstanding: number;
}

// All parties with a nonzero lifetime invoiced amount, and their current outstanding balance —
// the debtors/creditors summary.
export async function fetchAllPartyBalances(): Promise<PartyBalance[]> {
  const parties = await prisma.party.findMany({
    include: {
      salesInvoices: { where: { type: { in: ["SALES", "COMMISSION"] } } },
      purchaseInvoices: true,
    },
  });

  const balances: PartyBalance[] = [];
  for (const p of parties) {
    const allInvoices = p.type === "CLIENT" ? p.salesInvoices : p.purchaseInvoices;
    if (allInvoices.length === 0) continue;
    const invoices = allInvoices.filter((i) => i.status !== "CANCELLED");
    const invoiced = invoices.reduce((s, i) => s + toNumber(i.totalAmount), 0);
    const settled = invoices.reduce((s, i) => s + toNumber(i.amountPaid) + toNumber(i.tdsDeducted), 0);
    balances.push({
      id: p.id,
      name: p.name,
      nickname: p.nickname,
      type: p.type as "CLIENT" | "CREATOR",
      invoiced,
      outstanding: invoiced - settled,
    });
  }

  return balances.sort((a, b) => b.outstanding - a.outstanding);
}
