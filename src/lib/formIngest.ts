import { prisma } from "@/lib/prisma";
import { getSettings } from "@/lib/settings";
import { toNumber } from "@/lib/format";
import { extractPurchaseBill, GeminiExtractError } from "@/lib/geminiExtract";
import { detectPurchaseBillFileKind, mimeTypeForKind, extensionForKind } from "@/lib/purchaseBillFileType";
import { xlsxBufferToText, csvBufferToText, docxBufferToText } from "@/lib/purchaseBillTextExtract";
import { extractDriveFileId, downloadDriveFileAsUser, DriveSyncError } from "@/lib/googleDrive";
import { getFormResponseSheet, colorSheetRow, writeStatusCell, SheetSyncError } from "@/lib/googleSheets";
import { syncOriginalBillToDrive } from "@/lib/driveSync";
import { syncInvoiceToSheet } from "@/lib/sheetSync";
import { createPurchaseInvoice } from "@/lib/invoiceService";
import { sendPlainEmail } from "@/lib/email";
import { parseFlexibleDate } from "@/lib/importRegister";
import { checkBilledToEntity } from "@/lib/billedToCheck";

// Only this many brand-new bills get Gemini-extracted per run. Each one is a slow network call
// (up to ~45s through the extraction's own retry/fallback chain), but they're all downloaded and
// extracted CONCURRENTLY (see downloadAndExtractRow / Promise.allSettled below) rather than one
// after another, so the whole batch costs roughly as much wall-clock time as a single one would —
// not MAX_NEW_PER_RUN times as much. That's what keeps this safely inside the serverless
// function's 60s timeout even at this budget. Anything beyond this count on a given run just
// waits for the next one (or the next manual "Check now" click, which is cheap to repeat).
const MAX_NEW_PER_RUN = 5;
// Loose amount match tolerance (rupees) when reconciling a sheet row against an invoice that's
// already in the app but wasn't created from this form — rounding differences only.
const AMOUNT_TOLERANCE = 2;
const DATE_PROXIMITY_DAYS = 10;

export interface FormIngestSummary {
  attempted: boolean;
  ok: boolean;
  checked: number;
  created: number;
  matchedExisting: number;
  flagged: number;
  errors: string[];
  // Rows that still need a Gemini attempt but didn't get one this run, purely because the
  // per-run budget was already spent — not rows that failed. A caller doing a multi-round
  // catch-up should keep going as long as this is above 0, not stop just because one round
  // happened to flag something instead of creating something.
  remaining: number;
}

function findHeaderIndex(headers: string[], ...candidates: string[]): number {
  const norm = (s: string) => s.trim().toLowerCase();
  for (const c of candidates) {
    const idx = headers.findIndex((h) => norm(h) === norm(c));
    if (idx !== -1) return idx;
  }
  return -1;
}

// "1,30,000/-" / "71100" / "60,873" -> 130000 / 71100 / 60873
function parseRupeeAmount(text: string): number | null {
  const digits = text.replace(/[^\d.]/g, "");
  if (!digits) return null;
  const n = parseFloat(digits);
  return Number.isFinite(n) ? n : null;
}

async function matchOrCreateCreator(vendorName: string, extracted: Awaited<ReturnType<typeof extractPurchaseBill>>) {
  const creators = await prisma.party.findMany({ where: { type: "CREATOR" } });
  const vendorLower = vendorName.trim().toLowerCase();
  const matched =
    creators.find((c) => c.name.trim().toLowerCase() === vendorLower) ||
    creators.find(
      (c) => vendorLower.length > 2 && (c.name.toLowerCase().includes(vendorLower) || vendorLower.includes(c.name.toLowerCase()))
    );
  if (matched) return matched;
  if (!vendorName.trim()) return null;
  return prisma.party.create({
    data: {
      type: "CREATOR",
      name: vendorName,
      gstin: extracted.vendorGstin || "",
      panNo: extracted.vendorPan || "",
      bankAccName: extracted.vendorBankAccName || "",
      bankName: extracted.vendorBankName || "",
      bankAccNo: extracted.vendorBankAccNo || "",
      ifsc: extracted.vendorIfsc || "",
      upiId: extracted.vendorUpiId || "",
    },
  });
}

interface PendingNewRow {
  row: { rowIndex: number; values: string[]; alreadyGreen: boolean };
  fileId: string;
  rowDisplayName: string;
  rowInvoiceNumber: string;
}

// The slow, purely-network part of processing a brand-new row — downloading the attachment and
// running it through Gemini — pulled out so a batch of these can be kicked off concurrently
// (Promise.allSettled in syncFormResponses) instead of one at a time. Everything after this
// (matching/creating the creator, creating the invoice, filing to Drive, writing to the sheet)
// stays sequential, since those are fast DB/API writes where two rows running at once could race
// (e.g. two brand-new bills from the same not-yet-seen creator both trying to create that Party).
async function downloadAndExtractRow(
  item: PendingNewRow,
  config: { serviceAccountJson: string; formResponsesImpersonate: string },
  settings: { geminiApiKey: string; geminiModel: string }
) {
  const file = await downloadDriveFileAsUser({
    serviceAccountJson: config.serviceAccountJson,
    impersonate: config.formResponsesImpersonate,
    fileId: item.fileId,
  });
  const detected = detectPurchaseBillFileKind(file.name, file.mimeType);
  if ("error" in detected) throw new Error(detected.error);
  const resolvedMimeType = mimeTypeForKind(detected.kind, file.mimeType, file.name);

  const extracted =
    detected.kind === "pdf"
      ? await extractPurchaseBill({ kind: "pdf", buffer: file.buffer }, settings.geminiApiKey, settings.geminiModel)
      : detected.kind === "image"
      ? await extractPurchaseBill(
          { kind: "image", buffer: file.buffer, mimeType: resolvedMimeType },
          settings.geminiApiKey,
          settings.geminiModel
        )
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

  return { file, detected, resolvedMimeType, extracted };
}

// Auto-ingests a creator bill-submission Google Form: for each response row with an "Invoice
// Copy" attachment, either recognizes it as a bill already in the app (and just marks the row
// green), or downloads the attachment, runs it through the same Gemini extraction the manual
// upload uses, and creates the Purchase bill automatically. Never throws — a bad row is
// flagged and skipped, the rest of the run continues.
export async function syncFormResponses(): Promise<FormIngestSummary> {
  const config = await prisma.sheetSyncConfig.findUnique({ where: { id: 1 } });
  if (!config?.formResponsesSpreadsheetId || !config.serviceAccountJson || !config.formResponsesImpersonate) {
    return { attempted: false, ok: true, checked: 0, created: 0, matchedExisting: 0, flagged: 0, errors: [], remaining: 0 };
  }
  const settings = await getSettings();
  if (!settings.geminiApiKey) {
    return {
      attempted: true,
      ok: false,
      checked: 0,
      created: 0,
      matchedExisting: 0,
      flagged: 0,
      errors: ["No Gemini API key configured in Settings — needed to read the attached bills."],
      remaining: 0,
    };
  }

  const sheetName = config.formResponsesSheetName || "Form Responses 1";
  const errors: string[] = [];
  let checked = 0;
  let created = 0;
  let matchedExisting = 0;
  let flagged = 0;
  let remaining = 0;
  let newProcessedThisRun = 0;
  const pendingNew: PendingNewRow[] = [];

  let sheet;
  try {
    sheet = await getFormResponseSheet(config.serviceAccountJson, config.formResponsesSpreadsheetId, sheetName);
  } catch (err) {
    const message = err instanceof SheetSyncError ? err.message : err instanceof Error ? err.message : "Could not read the form responses sheet.";
    return { attempted: true, ok: false, checked: 0, created: 0, matchedExisting: 0, flagged: 0, errors: [message], remaining: 0 };
  }

  const nameCol = findHeaderIndex(sheet.headers, "Name");
  const channelCol = findHeaderIndex(sheet.headers, "Channel Name (YT or IG)", "Channel Name");
  const invoiceNumberCol = findHeaderIndex(sheet.headers, "Invoice Number");
  const invoiceDateCol = findHeaderIndex(sheet.headers, "Invoice Date");
  const payoutCol = findHeaderIndex(sheet.headers, "Total Payout (Rs.)", "Total Payout");
  const attachmentCol = findHeaderIndex(sheet.headers, "Invoice Copy");
  if (attachmentCol === -1) {
    return {
      attempted: true,
      ok: false,
      checked: 0,
      created: 0,
      matchedExisting: 0,
      flagged: 0,
      errors: ['No "Invoice Copy" column found in that sheet — check the tab name and headers in Settings.'],
      remaining: 0,
    };
  }

  // Not one of the form's own columns — one past the last real header, computed fresh from this
  // run's actual header row rather than a fixed index, so it never lands on a real answer even
  // after the form gains a new question and Sheets shifts everything after it. Holds the reason
  // a row couldn't be auto-processed, and doubles as a persistent "already attempted this one"
  // marker so a permanently-failing row doesn't eat the per-run Gemini budget on every single run
  // forever and block every row after it. Clearing the cell by hand asks for a retry.
  const statusCol = sheet.headers.length;

  for (const row of sheet.rows) {
    const attachmentLink = row.values[attachmentCol]?.trim();
    if (!attachmentLink) continue;
    const fileId = extractDriveFileId(attachmentLink);
    if (!fileId) continue;

    checked++;

    // Already resolved and colored green in a previous run — skip entirely, no DB lookup and
    // no Sheets write, so a form with months of accumulated history doesn't take longer and
    // longer to check every run (this was the actual cause of "check didn't finish in time" on
    // a sheet with a lot of history: every already-done row was being silently re-colored green
    // again, every single run, before the loop ever reached anything new). A row that's flagged
    // red instead still gets the cheap check below, since the matching invoice may have been
    // created since (e.g. by hand), which turns it green automatically.
    if (row.alreadyGreen) continue;

    const already = await prisma.invoice.findUnique({ where: { formSubmissionFileId: fileId } });
    if (already) {
      await colorSheetRow({
        serviceAccountJson: config.serviceAccountJson,
        spreadsheetId: config.formResponsesSpreadsheetId,
        sheetId: sheet.sheetId,
        rowIndex: row.rowIndex,
        columnCount: sheet.headers.length,
        color: "green",
      }).catch(() => {});
      // Only clears a genuine failure note (from a prior attempt that's now resolved) — never
      // an informational "created, but Drive filing failed" note, which stays relevant for an
      // invoice that already exists and won't be re-attempted.
      const existingNote = row.values[statusCol]?.trim();
      if (existingNote && !existingNote.startsWith("Created ")) {
        await writeStatusCell({
          serviceAccountJson: config.serviceAccountJson,
          spreadsheetId: config.formResponsesSpreadsheetId,
          sheetName,
          rowIndex: row.rowIndex,
          columnIndex: statusCol,
          value: "",
        }).catch(() => {});
      }
      continue;
    }

    // The form has both a "Name" and a "Channel Name" field, and an existing Creator party
    // could plausibly be stored under either one — both are tried as candidates for a match,
    // not just whichever happens to be first.
    const rowDisplayName =
      (nameCol !== -1 ? row.values[nameCol]?.trim() : "") || (channelCol !== -1 ? row.values[channelCol]?.trim() : "") || "";
    const rowNameCandidates = [nameCol !== -1 ? row.values[nameCol] : "", channelCol !== -1 ? row.values[channelCol] : ""]
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const rowInvoiceNumber = invoiceNumberCol !== -1 ? row.values[invoiceNumberCol]?.trim() : "";
    const rowPayout = payoutCol !== -1 ? parseRupeeAmount(row.values[payoutCol] || "") : null;
    const rowDate = invoiceDateCol !== -1 ? parseFlexibleDate(row.values[invoiceDateCol] || "") : null;

    // Reconcile against a bill already entered some other way, before touching Gemini at all.
    // No DB-level name filter here — a reverse-direction loose match (the row's name contains
    // the stored creator's shorter name, not the other way round) would otherwise never even
    // be fetched, so every un-tagged Purchase bill is pulled and matched in JS instead. Matches
    // either by (loose name + amount + nearby date) or by (the sheet's own Invoice Number +
    // amount) — the latter catches cases where the uploaded file was renamed, saved as a
    // different file type, or the creator name on file doesn't cleanly match the form's name
    // field, since the invoice number + amount pairing doesn't depend on any of that.
    if (rowPayout != null && (rowNameCandidates.length > 0 || rowInvoiceNumber)) {
      const candidates = await prisma.invoice.findMany({
        where: { type: "PURCHASE", formSubmissionFileId: null },
        include: { creator: true },
      });
      const reconciled = candidates.find((inv) => {
        const amountOk = Math.abs(toNumber(inv.totalAmount) - rowPayout) <= AMOUNT_TOLERANCE;
        if (!amountOk) return false;
        const invoiceNumberOk =
          !!rowInvoiceNumber && !!inv.vendorInvoiceNumber && rowInvoiceNumber.toLowerCase() === inv.vendorInvoiceNumber.trim().toLowerCase();
        if (invoiceNumberOk) return true;
        const creatorName = inv.creator?.name.trim().toLowerCase() || "";
        if (!creatorName) return false;
        const nameOk = rowNameCandidates.some((n) => creatorName.includes(n) || n.includes(creatorName));
        const dateOk =
          !rowDate || !inv.date || Math.abs(inv.date.getTime() - rowDate.getTime()) <= DATE_PROXIMITY_DAYS * 86400000;
        return nameOk && dateOk;
      });
      if (reconciled) {
        await prisma.invoice.update({ where: { id: reconciled.id }, data: { formSubmissionFileId: fileId } });
        await colorSheetRow({
          serviceAccountJson: config.serviceAccountJson,
          spreadsheetId: config.formResponsesSpreadsheetId,
          sheetId: sheet.sheetId,
          rowIndex: row.rowIndex,
          columnCount: sheet.headers.length,
          color: "green",
        }).catch(() => {});
        if (row.values[statusCol]?.trim()) {
          await writeStatusCell({
            serviceAccountJson: config.serviceAccountJson,
            spreadsheetId: config.formResponsesSpreadsheetId,
            sheetName,
            rowIndex: row.rowIndex,
            columnIndex: statusCol,
            value: "",
          }).catch(() => {});
        }
        matchedExisting++;
        continue;
      }
    }

    // A row already flagged with a reason on a previous run is left alone — otherwise a single
    // permanently-failing row would eat the one-per-run Gemini budget forever and block every
    // row after it from ever getting a turn. Clearing the cell by hand asks for a fresh attempt.
    if (row.values[statusCol]?.trim()) continue;

    // Brand new — needs Gemini. Budget-limited per run; anything past the budget is genuinely
    // still pending (not failed), so a multi-round catch-up knows there's more to do. The
    // actual download+extraction is deferred to the concurrent batch below rather than done
    // here inline.
    if (newProcessedThisRun >= MAX_NEW_PER_RUN) {
      remaining++;
      continue;
    }
    newProcessedThisRun++;
    pendingNew.push({ row, fileId, rowDisplayName, rowInvoiceNumber });
  }

  // Every queued row's download+Gemini extraction runs at once (see downloadAndExtractRow's own
  // comment for why) — everything from here on, for each row in turn, is back to sequential.
  const extractionResults = await Promise.allSettled(
    pendingNew.map((item) => downloadAndExtractRow(item, config, settings))
  );

  for (let i = 0; i < pendingNew.length; i++) {
    const { row, fileId, rowDisplayName, rowInvoiceNumber } = pendingNew[i];
    const settled = extractionResults[i];

    if (settled.status === "rejected") {
      const err = settled.reason;
      const message =
        err instanceof GeminiExtractError || err instanceof DriveSyncError || err instanceof Error
          ? err.message
          : "Could not process this row.";
      errors.push(`${rowDisplayName || `Row ${row.rowIndex + 1}`}: ${message}`);
      flagged++;

      // A transient failure (Gemini overloaded/rate-limited across every fallback model right
      // now) gets another shot on the next run instead of being permanently flagged — the row
      // is left uncolored and un-marked, same as a brand new row, so it's naturally retried
      // within the next run's budget rather than needing a human to notice and clear the cell.
      if (err instanceof GeminiExtractError && err.retryable) {
        remaining++;
        continue;
      }

      await colorSheetRow({
        serviceAccountJson: config.serviceAccountJson,
        spreadsheetId: config.formResponsesSpreadsheetId,
        sheetId: sheet.sheetId,
        rowIndex: row.rowIndex,
        columnCount: sheet.headers.length,
        color: "flag",
      }).catch(() => {});
      await writeStatusCell({
        serviceAccountJson: config.serviceAccountJson,
        spreadsheetId: config.formResponsesSpreadsheetId,
        sheetName,
        rowIndex: row.rowIndex,
        columnIndex: statusCol,
        value: message,
      }).catch(() => {});
      continue;
    }

    const { file, detected, resolvedMimeType, extracted } = settled.value;

    try {
      const creator = await matchOrCreateCreator(extracted.vendorName || rowDisplayName, extracted);
      if (!creator) throw new Error("Could not identify or create a creator for this bill.");

      const vendorInvoiceNumber = extracted.invoiceNumber?.trim();
      if (vendorInvoiceNumber) {
        const existingForCreator = await prisma.invoice.findMany({
          where: { type: "PURCHASE", creatorId: creator.id, vendorInvoiceNumber: { not: null } },
          select: { id: true, vendorInvoiceNumber: true, formSubmissionFileId: true },
        });
        const duplicate = existingForCreator.find(
          (inv) => inv.vendorInvoiceNumber?.trim().toLowerCase() === vendorInvoiceNumber.toLowerCase()
        );
        // The earlier name/amount/date reconciliation pass missed this one, but the extracted
        // invoice number says it's the same bill the creator already has on file — link it to
        // that existing bill (if it isn't linked to some other row already) instead of treating
        // a correctly-caught duplicate as a failure.
        if (duplicate && !duplicate.formSubmissionFileId) {
          await prisma.invoice.update({ where: { id: duplicate.id }, data: { formSubmissionFileId: fileId } });
          await colorSheetRow({
            serviceAccountJson: config.serviceAccountJson,
            spreadsheetId: config.formResponsesSpreadsheetId,
            sheetId: sheet.sheetId,
            rowIndex: row.rowIndex,
            columnCount: sheet.headers.length,
            color: "green",
          }).catch(() => {});
          matchedExisting++;
          continue;
        }
        if (duplicate) throw new Error(`Looks like a duplicate — ${creator.name} already has an invoice numbered "${vendorInvoiceNumber}" on file.`);
      }

      const billedToCheck = checkBilledToEntity(extracted, settings.gstin, settings.companyName);

      const { invoice } = await createPurchaseInvoice({
        creatorId: creator.id,
        date: extracted.invoiceDate || new Date().toISOString().slice(0, 10),
        dueDate: extracted.dueDate || null,
        billAmount: extracted.billAmount,
        gstAmount: extracted.gstAmount,
        reimbursements: extracted.reimbursements || 0,
        vendorInvoiceNumber: vendorInvoiceNumber || rowInvoiceNumber || "",
        hasSourcePdf: true,
        billedToMismatch: billedToCheck.mismatch,
        billedToDetected: billedToCheck.detected,
        notes: "",
        termsAndConditions: settings.termsAndConditions,
        lineItems:
          extracted.lineItems?.map((li) => ({
            description: li.description,
            link1: "",
            link2: "",
            qty: li.qty || 1,
            rate: li.rate || li.amount,
            amount: li.amount,
          })) || [],
      });

      await prisma.invoice.update({ where: { id: invoice.id }, data: { formSubmissionFileId: fileId } });

      const driveResult = await syncOriginalBillToDrive({
        fy: invoice.fy,
        month: invoice.month,
        number: invoice.number,
        partyName: creator.name,
        fileBuffer: file.buffer,
        mimeType: resolvedMimeType,
        fileExt: file.name.includes(".") ? file.name.split(".").pop()!.toLowerCase() : extensionForKind(detected.kind, resolvedMimeType),
      });
      if (driveResult.link) {
        await prisma.invoice.update({ where: { id: invoice.id }, data: { pdfPath: driveResult.link } });
        // createPurchaseInvoice's own finalize() already synced this row once, before this
        // file existed in Drive — re-synced now so the Register sheet's "Invoice Copy" column
        // picks up the link right away instead of waiting for some unrelated later save.
        invoice.pdfPath = driveResult.link;
        await syncInvoiceToSheet(invoice);
      }
      // A real Drive failure here (not just "not configured") used to be completely silent —
      // the invoice still gets created and the row still turns green (that's the actual
      // success that matters), but the original file never gets filed and there was no sign of
      // it anywhere. Recorded as an informational note, not a flag: it doesn't block future
      // runs from skipping this row, since the invoice already exists and shouldn't be redone.
      const driveFailed = driveResult.attempted && !driveResult.ok;
      if (driveFailed) {
        await writeStatusCell({
          serviceAccountJson: config.serviceAccountJson,
          spreadsheetId: config.formResponsesSpreadsheetId,
          sheetName,
          rowIndex: row.rowIndex,
          columnIndex: statusCol,
          value: `Created ${invoice.number}, but filing to Drive failed: ${driveResult.error || "unknown error"}`,
        }).catch(() => {});
      } else if (billedToCheck.mismatch) {
        // Same "informational, not a flag" treatment as a Drive failure above — the bill is
        // created either way, this just needs a human to get the creator to reissue it
        // correctly, not a retry.
        await writeStatusCell({
          serviceAccountJson: config.serviceAccountJson,
          spreadsheetId: config.formResponsesSpreadsheetId,
          sheetName,
          rowIndex: row.rowIndex,
          columnIndex: statusCol,
          value: `Created ${invoice.number}, but billed to ${billedToCheck.detected} instead of ${settings.companyName} — ask ${creator.name} to reissue it.`,
        }).catch(() => {});
      }

      await colorSheetRow({
        serviceAccountJson: config.serviceAccountJson,
        spreadsheetId: config.formResponsesSpreadsheetId,
        sheetId: sheet.sheetId,
        rowIndex: row.rowIndex,
        columnCount: sheet.headers.length,
        color: "green",
      }).catch(() => {});

      if (settings.emailFromAddress && settings.emailAppPassword) {
        await sendPlainEmail({
          fromAddress: settings.emailFromAddress,
          appPassword: settings.emailAppPassword,
          fromName: settings.companyName,
          to: settings.emailFromAddress,
          subject: `New Purchase bill auto-added: ${invoice.number} — ${creator.name}`,
          html: `<p>A new Purchase bill was auto-created from a form submission.</p><p><strong>${creator.name}</strong> — ${invoice.number} — ₹${toNumber(invoice.totalAmount).toLocaleString("en-IN")}</p>${driveFailed ? `<p style="color:#b45309">The original file could not be filed to Drive: ${driveResult.error || "unknown error"}. Re-upload it from the invoice page.</p>` : ""}${billedToCheck.mismatch ? `<p style="color:#b45309">This bill was addressed to ${billedToCheck.detected}, not ${settings.companyName} — ask ${creator.name} to reissue it, then fix this entry.</p>` : ""}`,
        }).catch(() => {});
      }

      created++;
    } catch (err) {
      // Extraction (the only step that can fail transiently via GeminiExtractError) already
      // succeeded by this point — see the rejected-extraction branch above for that case — so
      // anything thrown here (creator lookup, duplicate detection, invoice creation, Drive
      // filing) is a genuine failure worth a human's attention, not a retry candidate.
      const message =
        err instanceof GeminiExtractError || err instanceof DriveSyncError || err instanceof Error
          ? err.message
          : "Could not process this row.";
      errors.push(`${rowDisplayName || `Row ${row.rowIndex + 1}`}: ${message}`);
      flagged++;

      await colorSheetRow({
        serviceAccountJson: config.serviceAccountJson,
        spreadsheetId: config.formResponsesSpreadsheetId,
        sheetId: sheet.sheetId,
        rowIndex: row.rowIndex,
        columnCount: sheet.headers.length,
        color: "flag",
      }).catch(() => {});
      await writeStatusCell({
        serviceAccountJson: config.serviceAccountJson,
        spreadsheetId: config.formResponsesSpreadsheetId,
        sheetName,
        rowIndex: row.rowIndex,
        columnIndex: statusCol,
        value: message,
      }).catch(() => {});
    }
  }

  return { attempted: true, ok: true, checked, created, matchedExisting, flagged, errors, remaining };
}
