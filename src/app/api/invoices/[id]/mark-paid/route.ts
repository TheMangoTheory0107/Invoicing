import { NextRequest, NextResponse } from "next/server";
import { setInvoicePaidOverride } from "@/lib/markPaid";

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const { paid } = await req.json().catch(() => ({ paid: true }));
  try {
    const { invoice, syncResult } = await setInvoicePaidOverride(params.id, !!paid);
    return NextResponse.json({ invoice, syncResult });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not update this invoice's status.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
