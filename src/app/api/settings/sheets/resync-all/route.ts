import { NextRequest, NextResponse } from "next/server";
import { resyncAllInvoicesToSheets } from "@/lib/sheetSync";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// One-time (but safe to re-run) sweep that re-syncs every invoice's Register sheet row — used
// to backfill the "Invoice Copy" column onto invoices raised before it existed. See
// resyncAllInvoicesToSheets for the offset/remaining pagination contract.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const offset = typeof body?.offset === "number" && body.offset >= 0 ? body.offset : 0;
  const result = await resyncAllInvoicesToSheets(offset);
  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
