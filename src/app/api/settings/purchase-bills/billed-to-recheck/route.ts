import { NextResponse } from "next/server";
import { recheckPastPurchaseBills } from "@/lib/billedToRecheck";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// One round of the one-time sweep over Purchase bills created before the billed-to-entity
// check existed. Safe to re-run — each bill is only ever re-checked once (billedToCheckedAt).
export async function POST() {
  const result = await recheckPastPurchaseBills();
  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
