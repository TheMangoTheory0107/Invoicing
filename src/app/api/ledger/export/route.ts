import { NextRequest, NextResponse } from "next/server";
import { toCsv } from "@/lib/csv";
import { buildXlsxBuffer } from "@/lib/xlsx";
import { fetchAllPartyBalances } from "@/lib/ledger";

export const dynamic = "force-dynamic";

// Mirrors the filtering/sorting the Ledgers index page itself does, so what you download
// matches whatever's currently on screen rather than always exporting everyone.
export async function GET(req: NextRequest) {
  const asXlsx = req.nextUrl.searchParams.get("format") === "xlsx";
  const q = req.nextUrl.searchParams.get("q") || "";
  const sort = req.nextUrl.searchParams.get("sort") || "";

  const balances = await fetchAllPartyBalances();

  let filtered = balances;
  if (q) {
    const ql = q.toLowerCase();
    filtered = filtered.filter((b) => b.name.toLowerCase().includes(ql));
  }
  filtered = [...filtered].sort((a, b) => {
    if (sort === "name") return a.name.localeCompare(b.name);
    if (sort === "outstanding-asc") return a.outstanding - b.outstanding;
    return b.outstanding - a.outstanding;
  });

  const headers = ["Name", "Type", "Invoiced", "Outstanding"];
  const rows = filtered.map((b) => [b.name, b.type === "CLIENT" ? "Client" : "Creator", b.invoiced, b.outstanding]);

  if (asXlsx) {
    const buffer = await buildXlsxBuffer("Ledgers", headers, rows);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="ledgers.xlsx"`,
      },
    });
  }

  return new NextResponse(toCsv(headers, rows), {
    headers: {
      "Content-Type": "text/csv",
      "Content-Disposition": `attachment; filename="ledgers.csv"`,
    },
  });
}
