import { NextRequest, NextResponse } from "next/server";
import { formatDateDMY } from "@/lib/fy";
import { toCsv } from "@/lib/csv";
import { buildXlsxBuffer } from "@/lib/xlsx";
import { fetchPartyLedger, TYPE_LABEL } from "@/lib/ledger";

export const dynamic = "force-dynamic";

// A single party's statement — same rows the ledger detail page shows, filtered/sorted the
// same way, so this is the exact thing on screen turned into a file you can send on (to the
// party itself, or your CA) rather than a separate, possibly-out-of-sync export.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const asXlsx = req.nextUrl.searchParams.get("format") === "xlsx";
  const fy = req.nextUrl.searchParams.get("fy") || "";
  const month = req.nextUrl.searchParams.get("month") || "";
  const status = req.nextUrl.searchParams.get("status") || "";
  const q = req.nextUrl.searchParams.get("q") || "";
  const sort = req.nextUrl.searchParams.get("sort") || "";

  let party, allRows;
  try {
    ({ party, rows: allRows } = await fetchPartyLedger(params.id));
  } catch {
    return NextResponse.json({ error: "Party not found." }, { status: 404 });
  }

  let rows = allRows;
  if (fy) rows = rows.filter((r) => r.fy === fy);
  if (month) rows = rows.filter((r) => r.month === month);
  if (status === "OVERDUE") rows = rows.filter((r) => r.status === "OVERDUE");
  else if (status) rows = rows.filter((r) => r.status === status);
  if (q) {
    const ql = q.toLowerCase();
    rows = rows.filter((r) => r.invoiceNumber.toLowerCase().includes(ql));
  }
  rows = [...rows].sort((a, b) =>
    sort === "newest" ? b.date.getTime() - a.date.getTime() : a.date.getTime() - b.date.getTime()
  );

  const headers = ["Date", "Invoice", "Invoiced", "Settled", "Payment History", "Balance", "Status"];
  const dataRows = rows.map((r) => [
    formatDateDMY(r.date),
    `${TYPE_LABEL[r.invoiceType] || r.invoiceType} ${r.invoiceNumber}`,
    r.invoiced,
    r.settled,
    r.payments.map((p) => `${formatDateDMY(p.date)}: ${p.amount.toLocaleString("en-IN")}`).join("; "),
    Math.max(0, r.balance),
    r.status,
  ]);

  // Excel sheet names can't exceed 31 characters or contain \ / ? * [ ] : — the party's name
  // could easily hit either, so it's sanitized rather than passed straight through.
  const sheetName = party.name.replace(/[\\/?*[\]:]/g, "").slice(0, 31) || "Ledger";
  const filenameSafe = party.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase().replace(/^-+|-+$/g, "") || "party";

  if (asXlsx) {
    const buffer = await buildXlsxBuffer(sheetName, headers, dataRows);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="ledger-${filenameSafe}.xlsx"`,
      },
    });
  }

  return new NextResponse(toCsv(headers, dataRows), {
    headers: {
      "Content-Type": "text/csv",
      "Content-Disposition": `attachment; filename="ledger-${filenameSafe}.csv"`,
    },
  });
}
