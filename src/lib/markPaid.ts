import { prisma } from "@/lib/prisma";
import { syncInvoiceToSheet } from "@/lib/sheetSync";
import { recomputeInvoiceStatus } from "@/lib/payments";

// Forces an invoice to PAID regardless of a small leftover balance — a rounding difference, a
// bank transfer fee, a few rupees nobody is realistically going to chase — rather than leaving
// it sitting as PARTIAL (and OVERDUE once the due date passes) forever over an amount that will
// never actually be paid. amountPaid/tdsDeducted are left exactly as recorded, so the real
// payment history and the true residual balance both stay visible (the Register sheet
// highlights that residual red); only the status itself is overridden. Un-marking just
// recomputes status the normal way from the actual payments recorded, same as any other change.
export async function setInvoicePaidOverride(invoiceId: string, paid: boolean) {
  if (!paid) {
    return recomputeInvoiceStatus(invoiceId);
  }

  const updated = await prisma.invoice.update({
    where: { id: invoiceId },
    data: { status: "PAID" },
    include: { client: true, creator: true, payments: true },
  });
  const syncResult = await syncInvoiceToSheet(updated);
  return { invoice: updated, syncResult };
}
