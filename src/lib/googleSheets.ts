import { google } from "googleapis";

export class SheetSyncError extends Error {}

// The service account key is stored as raw JSON content (pasted into Settings), not a
// filesystem path — this needs to work on serverless hosting with no persistent disk, as
// well as the local Mac app.
function parseServiceAccount(json: string) {
  try {
    return JSON.parse(json) as { client_email: string; private_key: string };
  } catch {
    throw new SheetSyncError(
      "The service account key isn't valid JSON. Paste the full contents of the key file you downloaded from Google Cloud Console."
    );
  }
}

function getSheetsClient(json: string) {
  const key = parseServiceAccount(json);
  const auth = new google.auth.JWT({
    email: key.client_email,
    key: key.private_key,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  return google.sheets({ version: "v4", auth });
}

export async function testSheetConnection(spreadsheetId: string, serviceAccountJson: string) {
  const sheets = getSheetsClient(serviceAccountJson);
  try {
    const res = await sheets.spreadsheets.get({ spreadsheetId });
    const key = parseServiceAccount(serviceAccountJson);
    return {
      title: res.data.properties?.title || "(untitled)",
      sheetNames: (res.data.sheets || []).map((s) => s.properties?.title).filter(Boolean),
      serviceAccountEmail: key.client_email,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new SheetSyncError(
      `Could not open the spreadsheet. Make sure it's shared (Editor access) with the service account email, and the spreadsheet ID is correct. (${message})`
    );
  }
}

export interface FormResponseSheet {
  sheetId: number;
  headers: string[];
  // rowIndex is 0-indexed in grid terms (data starts at 1, header is 0). alreadyGreen means
  // this row was already colored green (fully resolved) as of this read — callers can skip
  // reprocessing it entirely without an extra round trip to check.
  rows: { rowIndex: number; values: string[]; alreadyGreen: boolean }[];
}

const ROW_GREEN = { red: 0.78, green: 0.94, blue: 0.8 };
const ROW_FLAG_RED = { red: 1, green: 0.87, blue: 0.86 };

function colorIsClose(
  color: { red?: number | null; green?: number | null; blue?: number | null } | null | undefined,
  target: { red: number; green: number; blue: number }
): boolean {
  if (!color) return false;
  const close = (v: number | null | undefined, t: number) => Math.abs((v ?? 0) - t) < 0.02;
  return close(color.red, target.red) && close(color.green, target.green) && close(color.blue, target.blue);
}

// Raw read of a whole tab — used for the Google Form responses sheet, which isn't a fixed
// register layout, just whatever columns the form happens to have. Also reads each row's
// current background color (scoped to column A only, so this stays cheap regardless of how
// many columns the form has) in the same metadata call that already fetches the sheet ID — at
// no extra round trip — so a caller can tell a fully-resolved row apart from one that still
// needs work without writing to the sheet just to find out.
export async function getFormResponseSheet(
  serviceAccountJson: string,
  spreadsheetId: string,
  sheetName: string
): Promise<FormResponseSheet> {
  const sheets = getSheetsClient(serviceAccountJson);
  const meta = await sheets.spreadsheets.get({
    spreadsheetId,
    ranges: [`${quoteSheetName(sheetName)}!A:A`],
    includeGridData: true,
    fields: "sheets.properties,sheets.data.rowData.values.userEnteredFormat.backgroundColor",
  });
  const sheetMeta = (meta.data.sheets || []).find((s) => s.properties?.title === sheetName);
  if (sheetMeta?.properties?.sheetId == null) {
    throw new SheetSyncError(`Tab "${sheetName}" not found in that spreadsheet.`);
  }
  const sheetId = sheetMeta.properties.sheetId;
  const rowData = sheetMeta.data?.[0]?.rowData || [];
  const isGreen = (rowIndex: number) => colorIsClose(rowData[rowIndex]?.values?.[0]?.userEnteredFormat?.backgroundColor, ROW_GREEN);

  const res = await sheets.spreadsheets.values.get({ spreadsheetId, range: quoteSheetName(sheetName) });
  const values = res.data.values || [];
  const headers = (values[0] || []).map((h) => String(h ?? "").trim());
  const rows = values.slice(1).map((row, i) => {
    const rowIndex = i + 1;
    return { rowIndex, values: row.map((c) => String(c ?? "")), alreadyGreen: isGreen(rowIndex) };
  });
  return { sheetId, headers, rows };
}

export type RowColor = "green" | "flag";

// Colors an entire row's background — green for "already in the app", flag-red for "couldn't
// process automatically, needs a look". Spans every column the sheet currently has so a wide
// form-response row is fully marked, not just its first few cells.
export async function colorSheetRow(params: {
  serviceAccountJson: string;
  spreadsheetId: string;
  sheetId: number;
  rowIndex: number;
  columnCount: number;
  color: RowColor;
}): Promise<void> {
  const { serviceAccountJson, spreadsheetId, sheetId, rowIndex, columnCount, color } = params;
  const sheets = getSheetsClient(serviceAccountJson);
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [
        {
          repeatCell: {
            range: {
              sheetId,
              startRowIndex: rowIndex,
              endRowIndex: rowIndex + 1,
              startColumnIndex: 0,
              endColumnIndex: columnCount,
            },
            cell: { userEnteredFormat: { backgroundColor: color === "green" ? ROW_GREEN : ROW_FLAG_RED } },
            fields: "userEnteredFormat.backgroundColor",
          },
        },
      ],
    },
  });
}

// Writes (or clears, with an empty string) a single cell's text — used to leave the reason a
// form-response row couldn't be auto-processed right next to the row itself, and doubles as the
// "has this row already been attempted" marker: once it holds text, later runs skip straight
// past it instead of burning the per-run budget retrying the same failure forever. Clearing the
// cell by hand is how a human asks for it to be retried.
export async function writeStatusCell(params: {
  serviceAccountJson: string;
  spreadsheetId: string;
  sheetName: string;
  rowIndex: number; // 0-indexed in grid terms, same as FormResponseSheet rows
  columnIndex: number;
  value: string;
}): Promise<void> {
  const { serviceAccountJson, spreadsheetId, sheetName, rowIndex, columnIndex, value } = params;
  const sheets = getSheetsClient(serviceAccountJson);
  const cell = `${columnLetter(columnIndex)}${rowIndex + 1}`;
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${quoteSheetName(sheetName)}!${cell}`,
    valueInputOption: "RAW",
    requestBody: { values: [[value]] },
  });
}

function quoteSheetName(sheetName: string): string {
  return `'${sheetName.replace(/'/g, "''")}'`;
}

async function getHeaderRow(
  sheets: Awaited<ReturnType<typeof getSheetsClient>>,
  spreadsheetId: string,
  sheetName: string,
  rowNumber: number = 1
): Promise<string[]> {
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${quoteSheetName(sheetName)}!${rowNumber}:${rowNumber}`,
  });
  return (res.data.values?.[0] || []).map((h) => String(h).trim());
}

// Finds an existing row by matching `keyHeader` column value, or returns null if not found.
async function findRowByKey(
  sheets: Awaited<ReturnType<typeof getSheetsClient>>,
  spreadsheetId: string,
  sheetName: string,
  keyColIndex: number,
  keyValue: string
): Promise<number | null> {
  const colLetter = columnLetter(keyColIndex);
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${quoteSheetName(sheetName)}!${colLetter}2:${colLetter}`,
  });
  const rows = res.data.values || [];
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][0] || "").trim() === keyValue) {
      return i + 2; // account for header row + 1-indexing
    }
  }
  return null;
}

const HIGHLIGHT_YELLOW = { red: 1, green: 1, blue: 0 };

// Only tabs from Apr'26 onward are in scope — older months (last FY) are closed out and
// shouldn't be touched. "Apr'26"/"Nov'26"/"July'26" etc.; a tab name that doesn't parse as a
// month'year at all (Agencies, Sales Register, Invoice, ...) is never in scope either way.
const MONTH_SCAN_CUTOFF = { year: 2026, month: 4 }; // April 2026
const MONTH_NUMBERS: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

function tabInScope(title: string): boolean {
  const match = title.trim().match(/^([A-Za-z]+)'(\d{2})$/);
  if (!match) return false;
  const monthNum = MONTH_NUMBERS[match[1].toLowerCase()];
  if (!monthNum) return false;
  const year = 2000 + parseInt(match[2], 10);
  return year > MONTH_SCAN_CUTOFF.year || (year === MONTH_SCAN_CUTOFF.year && monthNum >= MONTH_SCAN_CUTOFF.month);
}

// A share link carries a random per-copy tracking token in its query string (Instagram's
// ?xtok=/?obrf=/?rpxt=/... vary every time the same reel is re-shared) — the actual content is
// identified by the path alone, so that's all that's compared.
function normalizeLink(link: string): string {
  return link.trim().split(/[?#]/)[0].replace(/\/+$/, "");
}

// Every in-scope tab that happens to have both a "Link" and a "Bill No" column — the monthly
// creator-tracking tabs (named like "Oct'25", "Nov'26", ...) — gets scanned for rows whose Link
// matches one of this invoice's line items. The sheet's own team reshuffles these tabs'
// columns most months (renamed, added, or dropped), so headers are looked up fresh per tab
// rather than assumed; a tab missing either header is simply skipped, never guessed at.
async function findLinkTrackingTabs(
  sheets: Awaited<ReturnType<typeof getSheetsClient>>,
  spreadsheetId: string
): Promise<{ sheetId: number; title: string; linkCol: number; billNoCol: number; totalAmountCol: number }[]> {
  const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties" });
  const tabs = (meta.data.sheets || [])
    .map((s) => ({ sheetId: s.properties?.sheetId, title: s.properties?.title }))
    .filter((t): t is { sheetId: number; title: string } => t.sheetId != null && !!t.title && tabInScope(t.title));

  const norm = (s: string) => s.trim().toLowerCase();
  const qualifying: { sheetId: number; title: string; linkCol: number; billNoCol: number; totalAmountCol: number }[] = [];
  for (const tab of tabs) {
    const headers = await getHeaderRow(sheets, spreadsheetId, tab.title);
    const linkCol = headers.findIndex((h) => norm(h) === "link");
    const billNoCol = headers.findIndex((h) => norm(h) === "bill no");
    if (linkCol === -1 || billNoCol === -1) continue;
    const totalAmountCol = headers.findIndex((h) => norm(h) === "total amount");
    qualifying.push({ ...tab, linkCol, billNoCol, totalAmountCol });
  }
  return qualifying;
}

export interface LinkSyncResult {
  attempted: boolean;
  ok: boolean;
  matched: number;
  error?: string;
}

// Writes this invoice's number (and that specific line item's own amount, not the invoice
// total) into every monthly tab row whose Link matches one of the invoice's line items — the
// same job a hand-run Apps Script used to do, now automatic on save. Both written cells are
// highlighted yellow so it's obvious at a glance which Bill No entries came from the app.
export async function syncLineItemLinksToMonthlySheets(params: {
  serviceAccountJson: string;
  spreadsheetId: string;
  invoiceNumber: string;
  links: { link: string; amount: number }[];
}): Promise<LinkSyncResult> {
  const { serviceAccountJson, spreadsheetId, invoiceNumber, links } = params;
  if (links.length === 0) return { attempted: false, ok: true, matched: 0 };

  const sheets = getSheetsClient(serviceAccountJson);
  try {
    const tabs = await findLinkTrackingTabs(sheets, spreadsheetId);
    const byLink = new Map(links.map((l) => [normalizeLink(l.link), l.amount]));

    const requests: Record<string, unknown>[] = [];
    let matched = 0;

    for (const tab of tabs) {
      const colLetter1 = columnLetter(tab.linkCol);
      const res = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: `${quoteSheetName(tab.title)}!${colLetter1}2:${colLetter1}`,
      });
      const linkRows = res.data.values || [];

      for (let i = 0; i < linkRows.length; i++) {
        const rawCellLink = String(linkRows[i][0] || "").trim();
        if (!rawCellLink) continue;
        const cellLink = normalizeLink(rawCellLink);
        if (!byLink.has(cellLink)) continue;
        const amount = byLink.get(cellLink)!;
        const rowIndex = i + 1; // data starts at sheet row 2 -> 0-indexed grid row 1

        matched++;
        requests.push({
          updateCells: {
            rows: [
              {
                values: [
                  {
                    userEnteredValue: { stringValue: invoiceNumber },
                    userEnteredFormat: { backgroundColor: HIGHLIGHT_YELLOW },
                  },
                ],
              },
            ],
            fields: "userEnteredValue,userEnteredFormat.backgroundColor",
            start: { sheetId: tab.sheetId, rowIndex, columnIndex: tab.billNoCol },
          },
        });

        if (tab.totalAmountCol !== -1) {
          requests.push({
            updateCells: {
              rows: [
                {
                  values: [
                    {
                      userEnteredValue: { numberValue: amount },
                      userEnteredFormat: { backgroundColor: HIGHLIGHT_YELLOW },
                    },
                  ],
                },
              ],
              fields: "userEnteredValue,userEnteredFormat.backgroundColor",
              start: { sheetId: tab.sheetId, rowIndex, columnIndex: tab.totalAmountCol },
            },
          });
        }
      }
    }

    if (requests.length > 0) {
      await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } });
    }

    return { attempted: true, ok: true, matched };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected error syncing links.";
    return { attempted: true, ok: false, matched: 0, error: message };
  }
}

export interface LinkBackfillResult {
  ok: boolean;
  matched: number; // total cells written
  invoicesMatched: number; // distinct invoices that matched at least one row
  error?: string;
  // Diagnostics for the "0 matched" case — lets a human (or a follow-up debugging pass) see
  // the actual link formats being compared without another round trip.
  tabsScanned?: string[];
  sampleSheetLinks?: string[];
  sampleInvoiceLinks?: string[];
  // Deeper diagnosis of why tabsScanned came up empty — every tab title the service account
  // can actually see, which of those fall in the April-2026+ scan window, and for any in-window
  // tab that still didn't qualify, its actual header row (so a renamed/missing Link or Bill No
  // column is visible directly, instead of just "didn't qualify").
  allTabTitles?: string[];
  inScopeTabTitles?: string[];
  inScopeTabsMissingHeaders?: { title: string; headers: string[] }[];
}

// Diagnoses why findLinkTrackingTabs came up with nothing — same scope/header checks, but
// reporting every step instead of silently dropping anything that doesn't qualify.
async function diagnoseLinkTrackingTabs(
  serviceAccountJson: string,
  spreadsheetId: string
): Promise<{
  allTitles: string[];
  inScopeTitles: string[];
  inScopeMissingHeaders: { title: string; headers: string[] }[];
}> {
  const sheets = getSheetsClient(serviceAccountJson);
  const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties" });
  const allTitles = (meta.data.sheets || []).map((s) => s.properties?.title || "").filter(Boolean);
  const inScope = (meta.data.sheets || [])
    .map((s) => ({ sheetId: s.properties?.sheetId, title: s.properties?.title }))
    .filter((t): t is { sheetId: number; title: string } => t.sheetId != null && !!t.title && tabInScope(t.title));

  const norm = (s: string) => s.trim().toLowerCase();
  const inScopeMissingHeaders: { title: string; headers: string[] }[] = [];
  for (const tab of inScope) {
    const headers = await getHeaderRow(sheets, spreadsheetId, tab.title);
    const hasLink = headers.some((h) => norm(h) === "link");
    const hasBillNo = headers.some((h) => norm(h) === "bill no");
    if (!hasLink || !hasBillNo) inScopeMissingHeaders.push({ title: tab.title, headers });
  }
  return { allTitles, inScopeTitles: inScope.map((t) => t.title), inScopeMissingHeaders };
}

// A one-time catch-up run for invoices that existed before this sync was wired in. Reads each
// qualifying tab's Link column exactly once (not once per invoice — with dozens of invoices
// and dozens of tabs, re-scanning per invoice would be slow and risk the sheet's API rate
// limit), builds a single link -> row lookup, then writes every match in one batch.
export async function backfillLinksAcrossInvoices(params: {
  serviceAccountJson: string;
  spreadsheetId: string;
  invoices: { invoiceNumber: string; links: { link: string; amount: number }[] }[];
}): Promise<LinkBackfillResult> {
  const { serviceAccountJson, spreadsheetId, invoices } = params;
  const sheets = getSheetsClient(serviceAccountJson);
  try {
    const tabs = await findLinkTrackingTabs(sheets, spreadsheetId);

    const linkIndex = new Map<
      string,
      { sheetId: number; rowIndex: number; billNoCol: number; totalAmountCol: number }[]
    >();
    for (const tab of tabs) {
      const colLetter1 = columnLetter(tab.linkCol);
      const res = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: `${quoteSheetName(tab.title)}!${colLetter1}2:${colLetter1}`,
      });
      const linkRows = res.data.values || [];
      for (let i = 0; i < linkRows.length; i++) {
        const rawCellLink = String(linkRows[i][0] || "").trim();
        if (!rawCellLink) continue;
        const cellLink = normalizeLink(rawCellLink);
        const entry = { sheetId: tab.sheetId, rowIndex: i + 1, billNoCol: tab.billNoCol, totalAmountCol: tab.totalAmountCol };
        const list = linkIndex.get(cellLink);
        if (list) list.push(entry);
        else linkIndex.set(cellLink, [entry]);
      }
    }

    const requests: Record<string, unknown>[] = [];
    let matched = 0;
    let invoicesMatched = 0;

    for (const inv of invoices) {
      let invoiceHadMatch = false;
      for (const { link, amount } of inv.links) {
        const targets = linkIndex.get(normalizeLink(link));
        if (!targets) continue;
        for (const t of targets) {
          matched++;
          invoiceHadMatch = true;
          requests.push({
            updateCells: {
              rows: [
                {
                  values: [
                    {
                      userEnteredValue: { stringValue: inv.invoiceNumber },
                      userEnteredFormat: { backgroundColor: HIGHLIGHT_YELLOW },
                    },
                  ],
                },
              ],
              fields: "userEnteredValue,userEnteredFormat.backgroundColor",
              start: { sheetId: t.sheetId, rowIndex: t.rowIndex, columnIndex: t.billNoCol },
            },
          });
          if (t.totalAmountCol !== -1) {
            requests.push({
              updateCells: {
                rows: [
                  {
                    values: [
                      {
                        userEnteredValue: { numberValue: amount },
                        userEnteredFormat: { backgroundColor: HIGHLIGHT_YELLOW },
                      },
                    ],
                  },
                ],
                fields: "userEnteredValue,userEnteredFormat.backgroundColor",
                start: { sheetId: t.sheetId, rowIndex: t.rowIndex, columnIndex: t.totalAmountCol },
              },
            });
          }
        }
      }
      if (invoiceHadMatch) invoicesMatched++;
    }

    const CHUNK = 400;
    for (let i = 0; i < requests.length; i += CHUNK) {
      await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: requests.slice(i, i + CHUNK) } });
    }

    let diagnostics: Partial<LinkBackfillResult> = {};
    if (matched === 0) {
      diagnostics = {
        tabsScanned: tabs.map((t) => t.title),
        sampleSheetLinks: Array.from(linkIndex.keys()).slice(0, 5),
        sampleInvoiceLinks: invoices.flatMap((inv) => inv.links.map((l) => normalizeLink(l.link))).slice(0, 5),
      };
      if (tabs.length === 0) {
        const deep = await diagnoseLinkTrackingTabs(serviceAccountJson, spreadsheetId);
        diagnostics.allTabTitles = deep.allTitles;
        diagnostics.inScopeTabTitles = deep.inScopeTitles;
        diagnostics.inScopeTabsMissingHeaders = deep.inScopeMissingHeaders;
      }
    }

    return { ok: true, matched, invoicesMatched, ...diagnostics };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected error backfilling links.";
    return { ok: false, matched: 0, invoicesMatched: 0, error: message };
  }
}

function columnLetter(index: number): string {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

// Writes/updates a register row keyed by `keyHeader` (e.g. "Bill no" / "Invoice number"),
// mapping fields by header name. Only the specific cells for headers we know about are
// touched (via per-cell batchUpdate) so any extra columns the CA has added by hand — notes,
// manual flags, whatever — are never clobbered on an update.
const ROW_PAID_GREEN = { red: 0.2, green: 0.73, blue: 0.33 }; // bright — distinct from the softer ROW_GREEN above
const ROW_PARTIAL_YELLOW = { red: 1, green: 0.95, blue: 0.6 };
const ROW_CLEAR = { red: 1, green: 1, blue: 1 };
// A single cell's override color — e.g. the Balance column, when an invoice was manually
// marked Paid despite a small leftover balance (a rounding difference nobody's chasing): the
// row itself still reads green (Paid), but this flags that one cell for a human to glance at.
const CELL_RESIDUAL_RED = { red: 0.96, green: 0.78, blue: 0.78 };

export type RegisterRowColor = "paid" | "partial" | "none";

// Reads one register tab's key column (Bill no / Internal Ref) alongside another column,
// keyed by the key column's value — used to pull hand-typed payment references back into the
// app. One range read for the whole tab rather than per-row lookups.
export async function readRegisterColumnByKey(params: {
  serviceAccountJson: string;
  spreadsheetId: string;
  sheetName: string;
  keyHeader: string;
  valueHeader: string;
}): Promise<Map<string, string>> {
  const { serviceAccountJson, spreadsheetId, sheetName, keyHeader, valueHeader } = params;
  const sheets = getSheetsClient(serviceAccountJson);
  const headers = await getHeaderRow(sheets, spreadsheetId, sheetName);
  const norm = (s: string) => s.trim().toLowerCase();
  const keyColIndex = headers.findIndex((h) => norm(h) === norm(keyHeader));
  const valueColIndex = headers.findIndex((h) => norm(h) === norm(valueHeader));
  if (keyColIndex === -1 || valueColIndex === -1) return new Map();

  const lastCol = columnLetter(Math.max(keyColIndex, valueColIndex));
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${quoteSheetName(sheetName)}!A2:${lastCol}`,
  });
  const map = new Map<string, string>();
  for (const row of res.data.values || []) {
    const key = String(row[keyColIndex] ?? "").trim();
    if (!key) continue;
    map.set(key, String(row[valueColIndex] ?? "").trim());
  }
  return map;
}

export async function upsertRegisterRow(params: {
  serviceAccountJson: string;
  spreadsheetId: string;
  sheetName: string;
  keyHeader: string;
  keyValue: string;
  values: Record<string, string | number>;
  rowColor?: RegisterRowColor;
  // Applied after rowColor, on top of it — only the named column's single cell, not the whole
  // row. Currently only "red" (CELL_RESIDUAL_RED) exists, but typed as a union for whatever
  // comes next.
  cellHighlights?: { header: string; color: "red" }[];
}) {
  const { serviceAccountJson, spreadsheetId, sheetName, keyHeader, keyValue, values, rowColor, cellHighlights } = params;
  const sheets = getSheetsClient(serviceAccountJson);
  const headers = await getHeaderRow(sheets, spreadsheetId, sheetName);

  const norm = (s: string) => s.trim().toLowerCase();
  const keyColIndex = headers.findIndex((h) => norm(h) === norm(keyHeader));
  if (keyColIndex === -1) {
    throw new SheetSyncError(
      `Header "${keyHeader}" not found in row 1 of "${sheetName}". Check the sheet's column headers.`
    );
  }

  const existingRow = await findRowByKey(sheets, spreadsheetId, sheetName, keyColIndex, keyValue);

  let targetRow: number;
  if (existingRow) {
    targetRow = existingRow;
  } else {
    const lastRowRes = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${quoteSheetName(sheetName)}!A:A`,
    });
    targetRow = (lastRowRes.data.values?.length || 1) + 1;
  }

  const data = Object.entries(values)
    .map(([header, value]) => {
      const colIndex = headers.findIndex((h) => norm(h) === norm(header));
      if (colIndex === -1) return null;
      return {
        range: `${quoteSheetName(sheetName)}!${columnLetter(colIndex)}${targetRow}`,
        values: [[String(value)]],
      };
    })
    .filter((v): v is { range: string; values: string[][] } => v !== null);

  if (data.length > 0) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: { valueInputOption: "USER_ENTERED", data },
    });
  }

  if (rowColor || cellHighlights?.length) {
    const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties" });
    const sheetId = (meta.data.sheets || []).find((s) => s.properties?.title === sheetName)?.properties?.sheetId;
    if (sheetId != null) {
      const requests = [];
      if (rowColor) {
        const backgroundColor =
          rowColor === "paid" ? ROW_PAID_GREEN : rowColor === "partial" ? ROW_PARTIAL_YELLOW : ROW_CLEAR;
        requests.push({
          repeatCell: {
            range: {
              sheetId,
              startRowIndex: targetRow - 1,
              endRowIndex: targetRow,
              startColumnIndex: 0,
              endColumnIndex: headers.length,
            },
            cell: { userEnteredFormat: { backgroundColor } },
            fields: "userEnteredFormat.backgroundColor",
          },
        });
      }
      // Applied after the row-wide color above, so it overrides just this one cell on top of
      // whatever the row itself got colored.
      for (const highlight of cellHighlights || []) {
        const colIndex = headers.findIndex((h) => norm(h) === norm(highlight.header));
        if (colIndex === -1) continue;
        requests.push({
          repeatCell: {
            range: {
              sheetId,
              startRowIndex: targetRow - 1,
              endRowIndex: targetRow,
              startColumnIndex: colIndex,
              endColumnIndex: colIndex + 1,
            },
            cell: { userEnteredFormat: { backgroundColor: CELL_RESIDUAL_RED } },
            fields: "userEnteredFormat.backgroundColor",
          },
        });
      }
      if (requests.length > 0) {
        await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } });
      }
    }
  }
}

// Removes a register row entirely (not just clearing its cells) when its invoice is deleted
// from the app, so a deleted invoice doesn't linger in the sheet. A no-op if the row can't be
// found — already deleted, or never synced in the first place.
export async function deleteRegisterRow(params: {
  serviceAccountJson: string;
  spreadsheetId: string;
  sheetName: string;
  keyHeader: string;
  keyValue: string;
}) {
  const { serviceAccountJson, spreadsheetId, sheetName, keyHeader, keyValue } = params;
  const sheets = getSheetsClient(serviceAccountJson);

  const meta = await sheets.spreadsheets.get({ spreadsheetId });
  const sheetMeta = (meta.data.sheets || []).find(
    (s) => s.properties?.title?.trim().toLowerCase() === sheetName.trim().toLowerCase()
  );
  const sheetId = sheetMeta?.properties?.sheetId;
  if (sheetId === undefined || sheetId === null) return;

  const headers = await getHeaderRow(sheets, spreadsheetId, sheetName);
  const norm = (s: string) => s.trim().toLowerCase();
  const keyColIndex = headers.findIndex((h) => norm(h) === norm(keyHeader));
  if (keyColIndex === -1) return;

  const rowNumber = await findRowByKey(sheets, spreadsheetId, sheetName, keyColIndex, keyValue);
  if (!rowNumber) return;

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [
        {
          deleteDimension: {
            range: {
              sheetId,
              dimension: "ROWS",
              startIndex: rowNumber - 1,
              endIndex: rowNumber,
            },
          },
        },
      ],
    },
  });
}

// Capitalized for the tab name ("Nov 2026", "Sept 2026" — September is spelled out to 4
// letters in this workbook, every other month is 3), and re-used uppercased for the row's own
// "Month" cell ("NOV", "SEPT") since both conventions match this sheet's existing data exactly.
const TDS_MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"];

function tdsTrackerTabName(date: Date): string {
  return `${TDS_MONTH_NAMES[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

// Appends one row to the TDS tracker workbook's tab for this payment's month. That tab (e.g.
// "Nov 2026") must already exist — a brand-new month's tab is copied by hand from the previous
// month to carry over its formulas and formatting, same as every month in this workbook so far;
// this never creates one itself. Columns are matched by header name (not position), since the
// sheet's own "Sect" column is actually unused — the section code (194J/194H/194C) goes into
// the " Professional Fees (GST 18%) " column instead, matching how this sheet's owner already
// fills it in by hand.
export async function appendTdsTrackerRow(params: {
  serviceAccountJson: string;
  spreadsheetId: string;
  date: Date;
  particulars: string;
  panNo: string;
  sectionCode: string;
  tdsRate: string;
  total: number;
}): Promise<void> {
  const { serviceAccountJson, spreadsheetId, date, particulars, panNo, sectionCode, tdsRate, total } = params;
  const sheetName = tdsTrackerTabName(date);
  const sheets = getSheetsClient(serviceAccountJson);

  // Row 1 of each month's tab is a merged title ("Professional Fees (GST 18%) ... 1st Dec
  // 2026- 31st Dec 2026"), not the real column headers — those are row 2 ("Date / Particulars /
  // PAN No. / Sect / Professional Fees (GST 18%) / TDS / Month / Interest / Total"). Reading row
  // 1 by mistake would match "Professional Fees (GST 18%)" against row 1's own title text,
  // landing the section code alone in column A with nothing else filled in.
  let headers: string[];
  try {
    headers = await getHeaderRow(sheets, spreadsheetId, sheetName, 2);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new SheetSyncError(
      `Tab "${sheetName}" not found in the TDS tracker spreadsheet — copy a previous month's tab to create it first. (${message})`
    );
  }
  if (headers.length === 0) {
    throw new SheetSyncError(`Tab "${sheetName}" not found in the TDS tracker spreadsheet — copy a previous month's tab to create it first.`);
  }

  const norm = (s: string) => s.trim().toLowerCase();
  const findCol = (...candidates: string[]) => {
    for (const c of candidates) {
      const idx = headers.findIndex((h) => norm(h) === norm(c));
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const dateCol = findCol("date");
  const particularsCol = findCol("particulars");
  const panCol = findCol("pan no.", "pan no", "pan");
  const sectionCol = findCol("professional fees (gst 18%)", "sect");
  const rateCol = findCol("tds");
  const monthCol = findCol("month");
  const totalCol = findCol("total");

  const row = new Array(headers.length).fill("");
  if (dateCol !== -1) row[dateCol] = `${date.getUTCMonth() + 1}/${date.getUTCDate()}/${date.getUTCFullYear()}`;
  if (particularsCol !== -1) row[particularsCol] = particulars;
  if (panCol !== -1) row[panCol] = panNo;
  if (sectionCol !== -1) row[sectionCol] = sectionCode;
  if (rateCol !== -1) row[rateCol] = tdsRate;
  if (monthCol !== -1) row[monthCol] = TDS_MONTH_NAMES[date.getUTCMonth()].toUpperCase();
  if (totalCol !== -1) row[totalCol] = String(total);

  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${quoteSheetName(sheetName)}!A:${columnLetter(headers.length - 1)}`,
    valueInputOption: "USER_ENTERED",
    insertDataOption: "INSERT_ROWS",
    requestBody: { values: [row] },
  });
}
