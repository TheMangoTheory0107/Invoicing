import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

// Deliberately public (see middleware.ts PUBLIC_PATHS) — read-only, GET-only mirror of
// /api/settings/logo, so the logo can be embedded as a plain <img src> in outgoing emails.
// Email clients fetch images with no session cookie at all, so the authenticated settings
// route (which also allows uploading/deleting the logo) can't be used for this directly.
export const dynamic = "force-dynamic";

export async function GET() {
  const settings = await prisma.settings.findUnique({ where: { id: 1 } });
  if (!settings?.logoPath) {
    return NextResponse.json({ error: "No logo set." }, { status: 404 });
  }
  const match = /^data:([^;]+);base64,(.+)$/.exec(settings.logoPath);
  if (!match) {
    return NextResponse.json({ error: "Stored logo is invalid." }, { status: 404 });
  }
  const [, contentType, base64] = match;
  return new NextResponse(new Uint8Array(Buffer.from(base64, "base64")), {
    headers: { "Content-Type": contentType, "Cache-Control": "public, max-age=3600" },
  });
}
