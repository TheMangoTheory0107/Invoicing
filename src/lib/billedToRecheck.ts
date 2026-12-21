import { prisma } from "@/lib/prisma";
import { getSettings } from "@/lib/settings";
import { extractPurchaseBill, GeminiExtractError } from "@/lib/geminiExtract";
import { detectPurchaseBillFileKind, mimeTypeForKind } from "@/lib/purchaseBillFileType";
import { xlsxBufferToText, csvBufferToText, docxBufferToText } from "@/lib/purchaseBillTextExtract";
import { extractDriveFileId, downloadDriveFile, DriveSyncError } from "@/lib/googleDrive";
import { checkBilledToEntity } from "@/lib/billedToCheck";

// Only this many per run — each one re-reads a whole bill through Gemini, same cost/time as
// the original extraction, and has to fit inside the serverless function's time limit. The
// caller (the Settings page) loops this until `remaining` is 0, same pattern as the form-sync
// backlog catch-up.
const MAX_PER_RUN = 4;

export interface BilledToRecheckResult {
  attempted: boolean;
  ok: boolean;
  checked: number;
  mismatchesFound: number;
  skippedNoFile: number;
  remaining: number;
  errors: string[];
}

// One-time sweep over Purchase bills created before the billed-to-entity check existed —
// re-downloads each one's originally uploaded file from Drive and re-reads it through Gemini
// just to find out who it was actually addressed to, same check a newly-ingested bill gets
// automatically now. billedToCheckedAt marks a bill as done regardless of outcome, so re-running
// this never re-checks the same invoice twice, and a genuinely un-checkable bill (no stored
// source file) is marked done without ever being retried.
export async function recheckPastPurchaseBills(): Promise<BilledToRecheckResult> {
  const settings = await getSettings();
  const driveConfig = await prisma.sheetSyncConfig.findUnique({ where: { id: 1 } });

  if (!settings.geminiApiKey) {
    return { attempted: false, ok: false, checked: 0, mismatchesFound: 0, skippedNoFile: 0, remaining: 0, errors: ["No Gemini API key configured in Settings."] };
  }
  if (!driveConfig?.serviceAccountJson) {
    return { attempted: false, ok: false, checked: 0, mismatchesFound: 0, skippedNoFile: 0, remaining: 0, errors: ["No Google service account configured in Settings."] };
  }

  // A bill with no stored source file (manual entry, or never got filed to Drive) can never be
  // checked by re-reading it — marked done immediately, with no Gemini call spent on it, rather
  // than left to be "found" by the main query forever.
  const uncheckable = await prisma.invoice.updateMany({
    where: { type: "PURCHASE", billedToCheckedAt: null, OR: [{ hasSourcePdf: false }, { pdfPath: null }] },
    data: { billedToCheckedAt: new Date() },
  });

  const pending = await prisma.invoice.findMany({
    where: { type: "PURCHASE", hasSourcePdf: true, pdfPath: { not: null }, billedToCheckedAt: null },
    include: { creator: true },
    orderBy: { date: "asc" },
  });

  let checked = 0;
  let mismatchesFound = 0;
  let remaining = Math.max(0, pending.length - MAX_PER_RUN);
  const errors: string[] = [];

  for (const invoice of pending.slice(0, MAX_PER_RUN)) {
    try {
      const fileId = invoice.pdfPath ? extractDriveFileId(invoice.pdfPath) : null;
      if (!fileId) {
        await prisma.invoice.update({ where: { id: invoice.id }, data: { billedToCheckedAt: new Date() } });
        continue;
      }

      const file = await downloadDriveFile(driveConfig.serviceAccountJson, fileId);
      const detected = detectPurchaseBillFileKind(file.name, file.mimeType);
      if ("error" in detected) throw new Error(detected.error);
      const resolvedMimeType = mimeTypeForKind(detected.kind, file.mimeType, file.name);

      const extracted =
        detected.kind === "pdf"
          ? await extractPurchaseBill({ kind: "pdf", buffer: file.buffer }, settings.geminiApiKey, settings.geminiModel)
          : detected.kind === "image"
          ? await extractPurchaseBill({ kind: "image", buffer: file.buffer, mimeType: resolvedMimeType }, settings.geminiApiKey, settings.geminiModel)
          : await extractPurchaseBill(
              {
                kind: "text",
                content:
                  detected.kind === "xlsx"
                    ? await xlsxBufferToText(file.buffer)
                    : detected.kind === "docx"
                    ? await docxBufferToText(file.buffer)
                    : csvBufferToText(file.buffer),
              },
              settings.geminiApiKey,
              settings.geminiModel
            );

      const result = checkBilledToEntity(extracted, settings.gstin, settings.companyName);
      await prisma.invoice.update({
        where: { id: invoice.id },
        data: { billedToMismatch: result.mismatch, billedToDetected: result.detected, billedToCheckedAt: new Date() },
      });
      checked++;
      if (result.mismatch) mismatchesFound++;
    } catch (err) {
      // A transient Gemini outage (see GeminiExtractError.retryable) is left unchecked so a
      // later run retries it — anything else (a corrupt file, a Drive permissions issue) is
      // marked checked anyway so one bad bill can't block every bill after it forever.
      const retryable = err instanceof GeminiExtractError && err.retryable;
      if (!retryable) {
        await prisma.invoice.update({ where: { id: invoice.id }, data: { billedToCheckedAt: new Date() } }).catch(() => {});
      } else {
        remaining++;
      }
      const message = err instanceof GeminiExtractError || err instanceof DriveSyncError || err instanceof Error ? err.message : "Could not re-check this bill.";
      errors.push(`${invoice.number}: ${message}`);
    }
  }

  return { attempted: true, ok: true, checked, mismatchesFound, skippedNoFile: uncheckable.count, remaining, errors };
}
