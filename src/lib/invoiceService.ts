import { prisma } from "@/lib/prisma";
import { getSettings } from "@/lib/settings";
import { allocateInvoiceNumber } from "@/lib/numbering";
import { financialYearFor, monthLabel, parseDateOnly, addDays } from "@/lib/fy";
import type { InvoicePdfData } from "@/lib/pdf/InvoiceDocument";
import { syncInvoiceToSheet, deleteInvoiceFromSheet } from "@/lib/sheetSync";
import { syncInvoiceToDrive, deleteInvoiceDriveFile } from "@/lib/driveSync";
import { syncLineItemLinksToMonthlySheets, type LinkSyncResult } from "@/lib/googleSheets";
import { renderInvoicePdf } from "@/lib/pdf/generate";
import { toNumber } from "@/lib/format";
import { sendPlainEmail } from "@/lib/email";
import { signPayeeToken } from "@/lib/payeeConfirm";
import { appBaseUrl } from "@/lib/appUrl";
import type { SalesInvoiceInput, PurchaseInvoiceInput } from "@/lib/validation";

type InvoiceWithRelationsForPdf = Awaited<ReturnType<typeof fetchInvoiceForPdf>>;

function fetchInvoiceForPdf(invoiceId: string) {
  return prisma.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    include: {
      client: true,
      creator: true,
      lineItems: { orderBy: { sortOrder: "asc" } },
      creators: { orderBy: { sortOrder: "asc" } },
    },
  });
}

// Builds the PDF-ready data for an invoice from a fresh DB read — shared by the save path
// (for the Sheets sync payload) and the on-demand /api/invoices/[id]/pdf route.
export async function buildInvoicePdfData(invoiceId: string): Promise<InvoicePdfData> {
  const invoice = await fetchInvoiceForPdf(invoiceId);
  const settings = await getSettings();
  return buildPdfDataFromInvoice(invoice, settings);
}

function buildPdfDataFromInvoice(
  invoice: InvoiceWithRelationsForPdf,
  settings: Awaited<ReturnType<typeof getSettings>>
): InvoicePdfData {

  const billedParty =
    invoice.type !== "PURCHASE"
      ? invoice.client
        ? {
            name: invoice.client.name,
            gstin: invoice.client.gstin,
            address: invoice.client.address,
            email: invoice.client.email,
            phone: invoice.client.phone,
          }
        : null
      : invoice.creator
        ? {
            name: invoice.creator.name,
            gstin: invoice.creator.gstin,
            address: invoice.creator.address,
            email: invoice.creator.email,
            phone: invoice.creator.phone,
          }
        : null;

  const paymentDetails =
    invoice.type !== "PURCHASE"
      ? {
          accName: settings.bankAccName,
          bankName: settings.bankName,
          accNo: settings.bankAccNo,
          ifsc: settings.ifsc,
          upiId: settings.upiId,
          pan: settings.pan,
        }
      : {
          accName: invoice.creator?.bankAccName || "",
          bankName: invoice.creator?.bankName || "",
          accNo: invoice.creator?.bankAccNo || "",
          ifsc: invoice.creator?.ifsc || "",
          upiId: invoice.creator?.upiId || "",
          pan: invoice.creator?.panNo || "",
        };

  const pdfData: InvoicePdfData = {
    type: invoice.type as "SALES" | "PURCHASE" | "COMMISSION",
    number: invoice.number,
    date: invoice.date.toISOString(),
    poNumber: invoice.poNumber,
    collaborationBrand: invoice.collaborationBrand,
    brandColor: settings.brandColor,
    logoPath: settings.logoPath,
    signaturePath: settings.signaturePath,
    company: {
      name: settings.companyName,
      addressLine1: settings.addressLine1,
      addressLine2: settings.addressLine2,
      addressLine3: settings.addressLine3,
      sacCode: settings.sacCode,
      gstin: settings.gstin,
    },
    paymentDetails,
    billedParty,
    creators: invoice.creators.map((c) => ({
      name: c.name,
      address: c.address,
      email: c.email,
      phone: c.phone,
      pageHandle: c.pageHandle,
      gstNumber: c.gstNumber,
      link1: c.link1,
      link2: c.link2,
    })),
    lineItems: invoice.lineItems.map((li) => ({
      description: li.description,
      link1: li.link1,
      link2: li.link2,
      qty: toNumber(li.qty),
      rate: toNumber(li.rate),
      amount: toNumber(li.amount),
    })),
    billAmount: toNumber(invoice.billAmount),
    gstAmount: toNumber(invoice.gstAmount),
    reimbursements: toNumber(invoice.reimbursements),
    totalAmount: toNumber(invoice.totalAmount),
    termsAndConditions: invoice.termsAndConditions,
    generatedAt: invoice.createdAt.toISOString(),
  };

  return pdfData;
}

// Re-derives amountPaid/status from a fresh read after mutation and attempts a Sheets sync
// plus a Drive PDF upload (both no-ops unless configured in Settings). Shared by both create
// and update paths. The PDF itself is otherwise generated on demand (see buildInvoicePdfData)
// rather than cached to disk — it's only rendered here, in memory, when Drive sync is on.
async function finalize(invoiceId: string) {
  const invoice = await prisma.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    include: { client: true, creator: true, payments: true, lineItems: true },
  });

  const driveConfig = await prisma.sheetSyncConfig.findUnique({ where: { id: 1 } });

  // Sales/Commission line items carry the creator content links the monthly tracking sheets
  // key off of — Purchase bills don't have this concept, so they're skipped entirely. The
  // monthly tabs live in a separate internal execution-tracking spreadsheet, not the
  // Sales/Commission/Purchase Register workbook `spreadsheetId` points at.
  let linkSyncResult: LinkSyncResult = { attempted: false, ok: true, matched: 0 };
  if (invoice.type !== "PURCHASE" && driveConfig?.enabled && driveConfig.monthlyTrackingSpreadsheetId && driveConfig.serviceAccountJson) {
    const byLink = new Map<string, number>();
    for (const li of invoice.lineItems) {
      const amount = toNumber(li.amount);
      if (li.link1?.trim()) byLink.set(li.link1.trim(), amount);
      if (li.link2?.trim()) byLink.set(li.link2.trim(), amount);
    }
    if (byLink.size > 0) {
      linkSyncResult = await syncLineItemLinksToMonthlySheets({
        serviceAccountJson: driveConfig.serviceAccountJson,
        spreadsheetId: driveConfig.monthlyTrackingSpreadsheetId,
        invoiceNumber: invoice.number,
        links: Array.from(byLink, ([link, amount]) => ({ link, amount })),
      });
    }
  }
  let driveSyncResult = { attempted: false, ok: true } as Awaited<ReturnType<typeof syncInvoiceToDrive>>;
  // A Purchase bill that came from an uploaded vendor PDF skips this entirely: the original
  // file (uploaded separately via the extraction flow) is the record worth keeping in Drive,
  // not a second, Mango Theory-branded re-rendering of it. A manually-entered Purchase bill
  // (no upload) still gets this fallback PDF, since there's nothing else to file.
  const skipOwnPdf = invoice.type === "PURCHASE" && invoice.hasSourcePdf;
  if (!skipOwnPdf && driveConfig?.driveFolderId && driveConfig.serviceAccountJson) {
    // Rendering the PDF can throw (e.g. a bad Drive/PDF dependency in the deploy environment) —
    // that must never take down the invoice save itself, same as a Sheets/Drive API failure.
    try {
      const pdfData = await buildInvoicePdfData(invoiceId);
      const pdfBuffer = await renderInvoicePdf(pdfData);
      driveSyncResult = await syncInvoiceToDrive({
        type: invoice.type as "SALES" | "PURCHASE" | "COMMISSION",
        fy: invoice.fy,
        month: invoice.month,
        number: invoice.number,
        partyName: invoice.client?.name || invoice.creator?.name || "Unknown",
        pdfBuffer,
      });
      if (driveSyncResult.link) {
        await prisma.invoice.update({ where: { id: invoiceId }, data: { pdfPath: driveSyncResult.link } });
        // Reflected on the in-memory invoice before the Sheets sync below runs, so the Register
        // sheet's "Invoice Copy" link is already there on the very first sync instead of needing
        // a second save/payment update to pick it up.
        invoice.pdfPath = driveSyncResult.link;
      }
    } catch (err) {
      driveSyncResult = {
        attempted: true,
        ok: false,
        error: err instanceof Error ? err.message : "Unexpected error rendering the invoice PDF.",
      };
    }
  }

  // Runs last so it always has the freshest pdfPath — whether that came from the Drive upload
  // just above, or (for a Purchase bill with an uploaded source file) was already set before
  // finalize() was even called.
  const syncResult = await syncInvoiceToSheet(invoice);

  return { invoice, syncResult, driveSyncResult, linkSyncResult };
}

// Shared by Sales and Commission invoices — both are client-billed, same shape, same GST
// treatment; only the invoice type (and therefore the numbering series/prefix) differs.
async function createClientBilledInvoice(type: "SALES" | "COMMISSION", input: SalesInvoiceInput) {
  const date = parseDateOnly(input.date);
  const fy = financialYearFor(date);
  const month = monthLabel(date);
  const settings = await getSettings();
  const dueDate = input.dueDate ? parseDateOnly(input.dueDate) : addDays(date, settings.paymentTermsDays);

  const billAmount = input.lineItems.reduce((sum, li) => sum + li.amount, 0);
  const totalAmount = billAmount + input.gstAmount + input.reimbursements;

  const number = await allocateInvoiceNumber(type, fy);

  const invoice = await prisma.invoice.create({
    data: {
      type,
      number,
      fy,
      month,
      date,
      poNumber: input.poNumber || null,
      dueDate,
      clientId: input.clientId,
      collaborationBrand: input.collaborationBrand,
      billAmount,
      gstAmount: input.gstAmount,
      reimbursements: input.reimbursements,
      totalAmount,
      termsAndConditions: input.termsAndConditions,
      notes: input.notes,
      lineItems: {
        create: input.lineItems.map((li, i) => ({ ...li, sortOrder: i })),
      },
      creators: {
        create: input.creators.map((c, i) => ({ ...c, sortOrder: i })),
      },
    },
  });

  return finalize(invoice.id);
}

async function updateClientBilledInvoice(id: string, input: SalesInvoiceInput) {
  const date = parseDateOnly(input.date);
  const fy = financialYearFor(date);
  const month = monthLabel(date);
  const dueDate = input.dueDate ? parseDateOnly(input.dueDate) : null;

  const billAmount = input.lineItems.reduce((sum, li) => sum + li.amount, 0);
  const totalAmount = billAmount + input.gstAmount + input.reimbursements;

  await prisma.$transaction([
    prisma.lineItem.deleteMany({ where: { invoiceId: id } }),
    prisma.invoiceCreator.deleteMany({ where: { invoiceId: id } }),
    prisma.invoice.update({
      where: { id },
      data: {
        fy,
        month,
        date,
        poNumber: input.poNumber || null,
        dueDate: dueDate ?? undefined,
        clientId: input.clientId,
        collaborationBrand: input.collaborationBrand,
        billAmount,
        gstAmount: input.gstAmount,
        reimbursements: input.reimbursements,
        totalAmount,
        termsAndConditions: input.termsAndConditions,
        notes: input.notes,
        lineItems: { create: input.lineItems.map((li, i) => ({ ...li, sortOrder: i })) },
        creators: { create: input.creators.map((c, i) => ({ ...c, sortOrder: i })) },
      },
    }),
  ]);

  return finalize(id);
}

export function createSalesInvoice(input: SalesInvoiceInput) {
  return createClientBilledInvoice("SALES", input);
}

export function updateSalesInvoice(id: string, input: SalesInvoiceInput) {
  return updateClientBilledInvoice(id, input);
}

export function createCommissionInvoice(input: SalesInvoiceInput) {
  return createClientBilledInvoice("COMMISSION", input);
}

export function updateCommissionInvoice(id: string, input: SalesInvoiceInput) {
  return updateClientBilledInvoice(id, input);
}

export async function createPurchaseInvoice(
  input: PurchaseInvoiceInput
) {
  const date = parseDateOnly(input.date);
  const fy = financialYearFor(date);
  const month = monthLabel(date);
  const settings = await getSettings();
  // A creator's own agreed payment terms (set on their party record) win over the global
  // Purchase default — but an explicit due date passed in (typed by hand, or extracted from the
  // bill itself) always wins over both.
  let termsDays = settings.purchasePaymentTermsDays;
  if (!input.dueDate) {
    const creatorForTerms = await prisma.party.findUnique({
      where: { id: input.creatorId },
      select: { defaultPaymentTermsDays: true },
    });
    if (creatorForTerms?.defaultPaymentTermsDays != null) termsDays = creatorForTerms.defaultPaymentTermsDays;
  }
  const dueDate = input.dueDate ? parseDateOnly(input.dueDate) : addDays(date, termsDays);

  const totalAmount = input.billAmount + input.gstAmount + input.reimbursements;
  const number = await allocateInvoiceNumber("PURCHASE", fy);

  const invoice = await prisma.invoice.create({
    data: {
      type: "PURCHASE",
      number,
      fy,
      month,
      date,
      dueDate,
      creatorId: input.creatorId,
      billAmount: input.billAmount,
      gstAmount: input.gstAmount,
      reimbursements: input.reimbursements,
      totalAmount,
      termsAndConditions: input.termsAndConditions,
      notes: input.notes,
      linkedSalesInvoiceId: input.linkedSalesInvoiceId,
      vendorInvoiceNumber: input.vendorInvoiceNumber || null,
      hasSourcePdf: input.hasSourcePdf,
      billedToMismatch: input.billedToMismatch,
      billedToDetected: input.billedToDetected || null,
      // hasSourcePdf is only ever true when a real bill was actually read (manual upload or
      // auto-ingest), which is exactly when the billed-to check has something to look at — so
      // it doubles as "has this invoice been checked" with no separate flag needed.
      billedToCheckedAt: input.hasSourcePdf ? new Date() : null,
      lineItems: { create: input.lineItems.map((li, i) => ({ ...li, sortOrder: i })) },
    },
  });

  const result = await finalize(invoice.id);
  await sendPayeeReminderIfNeeded(result.invoice, settings);
  return result;
}

// A new Purchase bill means someone new (or someone not yet set up) needs paying — nudges the
// business owner to add that creator as a payee/beneficiary in the bank, with the bank details
// right there in the email, plus a one-click link to stop the reminder once it's actually done.
// Never blocks invoice creation: email failures are swallowed, same as every other notification
// in this app.
async function sendPayeeReminderIfNeeded(
  invoice: { id: string; number: string; creator: { id: string; name: string; payeeAdded: boolean; bankAccName: string | null; bankName: string | null; bankAccNo: string | null; ifsc: string | null; upiId: string | null } | null },
  settings: { emailFromAddress: string; emailAppPassword: string; companyName: string }
) {
  if (!invoice.creator || invoice.creator.payeeAdded) return;
  if (!settings.emailFromAddress || !settings.emailAppPassword) return;

  const creator = invoice.creator;
  const base = appBaseUrl();
  const token = signPayeeToken(creator.id);
  const bankLines = [
    creator.bankAccName && `Account Holder: ${creator.bankAccName}`,
    creator.bankName && `Bank: ${creator.bankName}`,
    creator.bankAccNo && `Account No: ${creator.bankAccNo}`,
    creator.ifsc && `IFSC: ${creator.ifsc}`,
    creator.upiId && `UPI ID: ${creator.upiId}`,
  ].filter(Boolean);

  await sendPlainEmail({
    fromAddress: settings.emailFromAddress,
    appPassword: settings.emailAppPassword,
    fromName: settings.companyName,
    to: settings.emailFromAddress,
    subject: `Add ${creator.name} as a payee — new Purchase bill ${invoice.number}`,
    html: `
      <p>A new Purchase bill was created for <strong>${creator.name}</strong> (${invoice.number}).</p>
      ${bankLines.length ? `<p>Bank details to add them as a payee:</p><ul>${bankLines.map((l) => `<li>${l}</li>`).join("")}</ul>` : "<p>No bank details on file for them yet — check the party record.</p>"}
      <p><a href="${base}/invoices/purchase/${invoice.id}">View the invoice</a></p>
      <p><a href="${base}/payee-confirm?party=${creator.id}&token=${token}">Mark ${creator.name} as added — stop this reminder for them</a></p>
    `,
  }).catch(() => {});
}

export async function updatePurchaseInvoice(id: string, input: PurchaseInvoiceInput) {
  const date = parseDateOnly(input.date);
  const fy = financialYearFor(date);
  const month = monthLabel(date);
  const dueDate = input.dueDate ? parseDateOnly(input.dueDate) : null;
  const totalAmount = input.billAmount + input.gstAmount + input.reimbursements;

  await prisma.$transaction([
    prisma.lineItem.deleteMany({ where: { invoiceId: id } }),
    prisma.invoice.update({
      where: { id },
      data: {
        fy,
        month,
        date,
        dueDate: dueDate ?? undefined,
        creatorId: input.creatorId,
        billAmount: input.billAmount,
        gstAmount: input.gstAmount,
        reimbursements: input.reimbursements,
        totalAmount,
        termsAndConditions: input.termsAndConditions,
        notes: input.notes,
        vendorInvoiceNumber: input.vendorInvoiceNumber || null,
        hasSourcePdf: input.hasSourcePdf,
        // Callers must carry the right value here same as hasSourcePdf: a normal edit (no new
        // file) passes through the invoice's existing billedToMismatch/billedToDetected
        // unchanged (see PurchaseInvoiceInitial), while "Replace it with this one" passes the
        // freshly recomputed check from the newly re-read file.
        billedToMismatch: input.billedToMismatch,
        billedToDetected: input.billedToDetected || null,
        lineItems: { create: input.lineItems.map((li, i) => ({ ...li, sortOrder: i })) },
      },
    }),
  ]);

  return finalize(id);
}

// Deletes an invoice, and — if it was the most recently numbered one in its type+FY — rolls
// the counter back so the next invoice created reuses that number instead of leaving a gap.
// Deleting an older invoice still leaves a gap, deliberately: renumbering already-issued
// invoices isn't safe to do automatically, and matches normal practice of never reusing or
// renumbering a number once a later one has been issued.
export async function deleteInvoiceById(id: string) {
  const invoice = await prisma.invoice.findUnique({ where: { id } });
  if (!invoice) return { syncResult: { attempted: false, ok: true }, driveSyncResult: { attempted: false, ok: true } };

  await prisma.invoice.delete({ where: { id } });
  const syncResult = await deleteInvoiceFromSheet(invoice);
  const driveSyncResult = invoice.pdfPath
    ? await deleteInvoiceDriveFile(invoice.pdfPath)
    : { attempted: false, ok: true };

  // Numbers are either "NNN/FY" (sequence first) or "PREFIX/FY/NNN" (sequence last) — the FY
  // segment always contains a dash (e.g. "26-27"), so the pure-digits segment is unambiguous.
  const seqPart = invoice.number.split("/").find((p) => /^\d+$/.test(p));
  if (!seqPart) return { syncResult, driveSyncResult };
  const seq = parseInt(seqPart, 10);

  const counter = await prisma.counter.findUnique({
    where: { type_fy: { type: invoice.type, fy: invoice.fy } },
  });
  if (counter && counter.lastNumber === seq) {
    await prisma.counter.update({
      where: { type_fy: { type: invoice.type, fy: invoice.fy } },
      data: { lastNumber: seq - 1 },
    });
  }
  return { syncResult, driveSyncResult };
}

// Generates one PURCHASE invoice per creator referenced on a SALES invoice, using the
// per-creator `amount` entered at sales-invoice creation time. Skips creators that already
// have a linked purchase bill for this sales invoice (idempotent).
export async function generatePurchaseBillsFromSalesInvoice(salesInvoiceId: string) {
  const sales = await prisma.invoice.findUniqueOrThrow({
    where: { id: salesInvoiceId },
    include: { creators: true },
  });
  if (sales.type !== "SALES") throw new Error("Not a sales invoice");

  const existingLinked = await prisma.invoice.findMany({
    where: { linkedSalesInvoiceId: salesInvoiceId },
    select: { creatorId: true },
  });
  const alreadyLinkedCreatorIds = new Set(existingLinked.map((i) => i.creatorId));

  const created: string[] = [];
  for (const c of sales.creators) {
    if (!c.partyId || alreadyLinkedCreatorIds.has(c.partyId)) continue;
    if (toNumber(c.amount) <= 0) continue;

    const result = await createPurchaseInvoice({
      creatorId: c.partyId,
      date: sales.date.toISOString().slice(0, 10),
      dueDate: null,
      billAmount: toNumber(c.amount),
      gstAmount: 0,
      reimbursements: 0,
      vendorInvoiceNumber: "",
      hasSourcePdf: false,
      billedToMismatch: false,
      lineItems: [
        {
          description: `Payout for ${sales.number}${sales.collaborationBrand ? ` — ${sales.collaborationBrand}` : ""}`,
          link1: c.link1 || "",
          link2: c.link2 || "",
          qty: 1,
          rate: toNumber(c.amount),
          amount: toNumber(c.amount),
        },
      ],
      termsAndConditions: "",
      notes: `Auto-generated from Sales invoice ${sales.number}`,
      linkedSalesInvoiceId: salesInvoiceId,
    });
    created.push(result.invoice.id);
  }
  return created;
}
