"use client";

import { useRef, useState } from "react";
import type { SheetSyncConfig } from "@prisma/client";

export default function SheetSyncForm({ config }: { config: SheetSyncConfig }) {
  const [form, setForm] = useState({
    spreadsheetId: config.spreadsheetId,
    salesSheetName: config.salesSheetName,
    purchaseSheetName: config.purchaseSheetName,
    commissionSheetName: config.commissionSheetName,
    serviceAccountJson: config.serviceAccountJson,
    enabled: config.enabled,
    driveFolderId: config.driveFolderId,
    formResponsesSpreadsheetId: config.formResponsesSpreadsheetId,
    formResponsesSheetName: config.formResponsesSheetName,
    formResponsesImpersonate: config.formResponsesImpersonate,
    monthlyTrackingSpreadsheetId: config.monthlyTrackingSpreadsheetId,
    tdsSpreadsheetId: config.tdsSpreadsheetId,
  });
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [testResult, setTestResult] = useState<
    { ok: true; title: string; sheetNames: string[]; email: string } | { ok: false; error: string } | null
  >(null);
  const [testing, setTesting] = useState(false);
  const [driveTestResult, setDriveTestResult] = useState<
    { ok: true; name: string; email: string } | { ok: false; error: string } | null
  >(null);
  const [driveTesting, setDriveTesting] = useState(false);
  const [backfilling, setBackfilling] = useState(false);
  const [backfillResult, setBackfillResult] = useState<
    | {
        ok: true;
        matched: number;
        invoicesMatched: number;
        invoicesChecked: number;
        invoicesWithLinks: number;
        tabsScanned?: string[];
        sampleSheetLinks?: string[];
        sampleInvoiceLinks?: string[];
        allTabTitles?: string[];
        inScopeTabTitles?: string[];
        inScopeTabsMissingHeaders?: { title: string; headers: string[] }[];
      }
    | { ok: false; error: string }
    | null
  >(null);
  const [refBackfilling, setRefBackfilling] = useState(false);
  const [refBackfillResult, setRefBackfillResult] = useState<
    | { ok: true; invoicesChecked: number; paymentsUpdated: number }
    | { ok: false; error: string }
    | null
  >(null);
  const [tdsCatchingUp, setTdsCatchingUp] = useState(false);
  const [tdsCatchUpResult, setTdsCatchUpResult] = useState<
    | { ok: true; checked: number; synced: number; errors: string[] }
    | { ok: false; error: string }
    | null
  >(null);
  const [formSyncing, setFormSyncing] = useState(false);
  const [formSyncLooping, setFormSyncLooping] = useState(false);
  const formSyncStopRef = useRef(false);
  const [billedToRecheckLooping, setBilledToRecheckLooping] = useState(false);
  const billedToRecheckStopRef = useRef(false);
  const [billedToRecheckResult, setBilledToRecheckResult] = useState<
    | { ok: true; checked: number; mismatchesFound: number; skippedNoFile: number; errors: string[]; rounds: number }
    | { ok: false; error: string }
    | null
  >(null);
  const [formSyncResult, setFormSyncResult] = useState<
    | { ok: true; checked: number; created: number; matchedExisting: number; flagged: number; errors: string[]; rounds?: number }
    | { ok: false; error: string }
    | null
  >(null);
  const [resyncLooping, setResyncLooping] = useState(false);
  const resyncStopRef = useRef(false);
  const [resyncResult, setResyncResult] = useState<
    | { ok: true; synced: number; errors: string[]; rounds: number }
    | { ok: false; error: string }
    | null
  >(null);

  function set<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  async function onSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    const res = await fetch("/api/settings/sheets", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(form),
    });
    setSaving(false);
    if (res.ok) setSavedAt(Date.now());
  }

  async function onTest() {
    setTesting(true);
    setTestResult(null);
    const res = await fetch("/api/settings/sheets/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        spreadsheetId: form.spreadsheetId,
        serviceAccountJson: form.serviceAccountJson,
      }),
    });
    const data = await res.json();
    setTesting(false);
    if (res.ok) {
      setTestResult({ ok: true, title: data.title, sheetNames: data.sheetNames, email: data.serviceAccountEmail });
    } else {
      setTestResult({ ok: false, error: data.error });
    }
  }

  async function onTestDrive() {
    setDriveTesting(true);
    setDriveTestResult(null);
    const res = await fetch("/api/settings/drive/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        folderId: form.driveFolderId,
        serviceAccountJson: form.serviceAccountJson,
      }),
    });
    const data = await res.json();
    setDriveTesting(false);
    if (res.ok) {
      setDriveTestResult({ ok: true, name: data.name, email: data.serviceAccountEmail });
    } else {
      setDriveTestResult({ ok: false, error: data.error });
    }
  }

  async function onBackfill() {
    if (
      !confirm(
        "This scans every monthly tab from April 2026 onward for Link matches against every existing Sales/Commission invoice, and writes Bill No + that line item's amount wherever it finds one. Matching cells get highlighted yellow. Safe to re-run, but it does write to the live sheet now — continue?"
      )
    ) {
      return;
    }
    setBackfilling(true);
    setBackfillResult(null);
    const res = await fetch("/api/settings/sheets/backfill-links", { method: "POST" });
    const data = await res.json();
    setBackfilling(false);
    setBackfillResult(res.ok ? { ok: true, ...data } : { ok: false, error: data.error || "Could not run the backfill." });
  }

  async function onBackfillPaymentReferences() {
    if (
      !confirm(
        "This reads the \"UTR / Reference\" column out of the Sales/Commission/Purchase Register tabs and writes it onto the matching payment(s) already recorded in the app, overwriting any reference already set there.\n\n" +
          "It matches references to payments purely by order (1st reference → 1st payment, 2nd → 2nd, ...) with no cross-check — if a row's references and this app's payments aren't in the exact same order and count (e.g. a reference was added as a note, or a payment was deleted), a reference can land on the wrong payment with no warning. Only run this right after entering/reviewing that row's references, and check a few results afterwards. Continue?"
      )
    ) {
      return;
    }
    setRefBackfilling(true);
    setRefBackfillResult(null);
    const res = await fetch("/api/settings/sheets/backfill-payment-references", { method: "POST" });
    const data = await res.json();
    setRefBackfilling(false);
    setRefBackfillResult(res.ok ? { ok: true, ...data } : { ok: false, error: data.error || "Could not run the backfill." });
  }

  async function onTdsCatchUp() {
    setTdsCatchingUp(true);
    setTdsCatchUpResult(null);
    const res = await fetch("/api/settings/sheets/tds-catchup", { method: "POST" });
    const data = await res.json();
    setTdsCatchingUp(false);
    setTdsCatchUpResult(res.ok ? { ok: true, ...data } : { ok: false, error: data.error || "Could not run the catch-up." });
  }

  type SyncRoundResult =
    | { kind: "ok"; checked: number; created: number; matchedExisting: number; flagged: number; errors: string[]; remaining: number }
    | { kind: "not-configured" }
    | { kind: "timeout" }
    | { kind: "error"; error: string };

  // One call to the sync endpoint — saves whatever's currently in the fields first, so a check
  // always reflects what's on screen rather than whatever was last saved.
  async function runSyncRound(): Promise<SyncRoundResult> {
    const saveRes = await fetch("/api/settings/sheets", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(form),
    });
    if (!saveRes.ok) return { kind: "error", error: "Could not save these fields — fix any errors above and try again." };
    setSavedAt(Date.now());
    const res = await fetch("/api/settings/sheets/form-sync", { method: "POST" });
    const data = await res.json().catch(() => null);
    if (!data) return { kind: "timeout" };
    if (res.ok && data.attempted === false) return { kind: "not-configured" };
    if (!res.ok || data.ok === false) return { kind: "error", error: data.error || data.errors?.[0] || "Could not run the sync." };
    return {
      kind: "ok",
      checked: data.checked,
      created: data.created,
      matchedExisting: data.matchedExisting,
      flagged: data.flagged,
      errors: data.errors || [],
      remaining: data.remaining ?? 0,
    };
  }

  function describeRoundFailure(result: Extract<SyncRoundResult, { kind: "not-configured" | "timeout" | "error" }>): string {
    if (result.kind === "timeout") {
      return "The check didn't finish in time (a bill can be slow to read) — your settings are saved, just try again to pick up where it left off.";
    }
    if (result.kind === "not-configured") {
      return "Nothing to check — fill in the Spreadsheet ID, Tab name, and impersonate mailbox above (and the service account JSON further up this page), then try again.";
    }
    return result.error;
  }

  // A single on-demand check — same as waiting for the once-a-day automatic run.
  async function onFormSync() {
    setFormSyncing(true);
    setFormSyncResult(null);
    try {
      const result = await runSyncRound();
      setFormSyncResult(result.kind === "ok" ? { ok: true, ...result } : { ok: false, error: describeRoundFailure(result) });
    } catch {
      setFormSyncResult({ ok: false, error: "Could not reach the server — check your connection and try again." });
    } finally {
      setFormSyncing(false);
    }
  }

  // Repeats the check automatically to clear a backlog of old submissions — each round only
  // auto-creates one brand-new bill (to stay well under the server's time limit), so catching up
  // on many old rows would otherwise mean clicking "Check now" over and over by hand. Stops once
  // the server says nothing is left genuinely pending (every row is either resolved or flagged
  // with a reason) — not just because one particular round happened to flag something instead of
  // creating something, which still leaves later rows untouched. Can also be stopped early.
  async function onFormSyncAll() {
    setFormSyncLooping(true);
    formSyncStopRef.current = false;
    setFormSyncResult(null);
    const totals = { checked: 0, created: 0, matchedExisting: 0, flagged: 0, errors: [] as string[] };
    let rounds = 0;
    try {
      while (rounds < 200 && !formSyncStopRef.current) {
        rounds++;
        let result: SyncRoundResult;
        try {
          result = await runSyncRound();
        } catch {
          setFormSyncResult({ ok: false, error: "Could not reach the server — check your connection and try again." });
          return;
        }
        if (result.kind !== "ok") {
          setFormSyncResult({ ok: false, error: describeRoundFailure(result) });
          return;
        }
        totals.checked = result.checked;
        totals.created += result.created;
        totals.matchedExisting += result.matchedExisting;
        totals.flagged += result.flagged;
        totals.errors.push(...result.errors);
        setFormSyncResult({ ok: true, ...totals, rounds });
        if (result.remaining <= 0) break;
      }
    } finally {
      setFormSyncLooping(false);
    }
  }

  // One-time sweep over Purchase bills created before this check existed. Each round re-reads
  // a handful of bills through Gemini (bounded by the server's own per-run budget), so a
  // backlog of ~100 old bills takes several rounds — looped the same way as the form-sync
  // backlog catch-up above, and safe to stop/resume any time since every bill is only ever
  // re-checked once (billedToCheckedAt).
  async function onBilledToRecheckAll() {
    setBilledToRecheckLooping(true);
    billedToRecheckStopRef.current = false;
    setBilledToRecheckResult(null);
    const totals = { checked: 0, mismatchesFound: 0, skippedNoFile: 0, errors: [] as string[] };
    let rounds = 0;
    try {
      while (rounds < 100 && !billedToRecheckStopRef.current) {
        rounds++;
        let res: Response;
        let data: { attempted: boolean; ok: boolean; checked: number; mismatchesFound: number; skippedNoFile: number; remaining: number; errors: string[] } | { error: string };
        try {
          res = await fetch("/api/settings/purchase-bills/billed-to-recheck", { method: "POST" });
          data = await res.json();
        } catch {
          setBilledToRecheckResult({ ok: false, error: "Could not reach the server — check your connection and try again." });
          return;
        }
        if (!res.ok || !("attempted" in data) || !data.ok) {
          setBilledToRecheckResult({ ok: false, error: ("error" in data && data.error) || ("errors" in data && data.errors[0]) || "Could not run the check." });
          return;
        }
        totals.checked += data.checked;
        totals.mismatchesFound += data.mismatchesFound;
        totals.skippedNoFile += data.skippedNoFile;
        totals.errors.push(...data.errors);
        setBilledToRecheckResult({ ok: true, ...totals, rounds });
        if (data.remaining <= 0) break;
      }
    } finally {
      setBilledToRecheckLooping(false);
    }
  }

  // One-time sweep that re-syncs every existing invoice's Register row — used to backfill the
  // "Invoice Copy" Drive link column onto invoices saved before it existed. Unlike the sweeps
  // above, the server has no "already done" marker to resume from (a resync is always safe to
  // repeat), so this one tracks its own offset client-side across rounds instead.
  async function onResyncAll() {
    setResyncLooping(true);
    resyncStopRef.current = false;
    setResyncResult(null);
    const totals = { synced: 0, errors: [] as string[] };
    let offset = 0;
    let rounds = 0;
    try {
      while (rounds < 100 && !resyncStopRef.current) {
        rounds++;
        let res: Response;
        let data: { attempted: boolean; ok: boolean; synced: number; processed: number; remaining: number; errors: string[] } | { error: string };
        try {
          res = await fetch("/api/settings/sheets/resync-all", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ offset }),
          });
          data = await res.json();
        } catch {
          setResyncResult({ ok: false, error: "Could not reach the server — check your connection and try again." });
          return;
        }
        if (!res.ok || !("attempted" in data) || !data.ok) {
          setResyncResult({ ok: false, error: ("error" in data && data.error) || ("errors" in data && data.errors[0]) || "Could not run the sync." });
          return;
        }
        totals.synced += data.synced;
        totals.errors.push(...data.errors);
        setResyncResult({ ok: true, ...totals, rounds });
        offset += data.processed;
        if (data.remaining <= 0 || data.processed === 0) break;
      }
    } finally {
      setResyncLooping(false);
    }
  }

  return (
    <form onSubmit={onSave} className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-slate-800">Google Sheets &amp; Drive sync</h2>
        <p className="text-xs text-slate-500 mt-1">
          Push register rows to a Google Sheet, and file every generated invoice PDF into a
          Google Drive folder — both use the same service account JSON key below (from Google
          Cloud Console). Share the Sheet with that service account&apos;s email as an Editor to
          turn Sheets sync on; leave it blank to skip it.
        </p>
        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-3 py-2 mt-2">
          The Drive folder must be inside a <strong>Shared Drive</strong> (Workspace only), not a
          regular My Drive folder — Google no longer gives service accounts their own storage, so
          uploads to an ordinary shared folder always fail. Create a Shared Drive, add the service
          account&apos;s email as a member (Content Manager or higher), then use a folder ID from
          inside that Shared Drive below.
        </p>
      </div>

      <label className="block">
        <span className="block text-xs font-medium text-slate-600 mb-1">Spreadsheet ID</span>
        <input
          value={form.spreadsheetId}
          onChange={(e) => set("spreadsheetId", e.target.value)}
          placeholder="the long ID from the sheet's URL"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
        />
      </label>

      <div className="grid grid-cols-3 gap-4">
        <label className="block">
          <span className="block text-xs font-medium text-slate-600 mb-1">Sales Register tab name</span>
          <input
            value={form.salesSheetName}
            onChange={(e) => set("salesSheetName", e.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
          />
        </label>
        <label className="block">
          <span className="block text-xs font-medium text-slate-600 mb-1">Commission Register tab name</span>
          <input
            value={form.commissionSheetName}
            onChange={(e) => set("commissionSheetName", e.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
          />
        </label>
        <label className="block">
          <span className="block text-xs font-medium text-slate-600 mb-1">Purchase Register tab name</span>
          <input
            value={form.purchaseSheetName}
            onChange={(e) => set("purchaseSheetName", e.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
          />
        </label>
      </div>

      <label className="block">
        <span className="block text-xs font-medium text-slate-600 mb-1">
          Service account JSON key
        </span>
        <textarea
          value={form.serviceAccountJson}
          onChange={(e) => set("serviceAccountJson", e.target.value)}
          placeholder='Paste the full contents of the downloaded key file, e.g. {"type": "service_account", ...}'
          rows={4}
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-brand"
        />
      </label>

      <label className="block">
        <span className="block text-xs font-medium text-slate-600 mb-1">
          Drive folder ID <span className="font-normal text-slate-400">(optional — files every invoice PDF automatically)</span>
        </span>
        <input
          value={form.driveFolderId}
          onChange={(e) => set("driveFolderId", e.target.value)}
          placeholder="the long ID from the folder's URL"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
        />
        <p className="text-xs text-slate-400 mt-1">
          PDFs are saved as {"{folder}"}/Sales Invoices|Commission Invoices|Purchase Bills/{"{FY}"}/{"{invoice number}"} - {"{party}"}.pdf
        </p>
      </label>

      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={form.enabled}
          onChange={(e) => set("enabled", e.target.checked)}
        />
        Enable automatic Sheets sync on invoice save / payment
      </label>

      <div className="flex items-center gap-3 pt-2">
        <button
          type="submit"
          disabled={saving}
          className="rounded-md bg-brand text-white text-sm font-medium px-4 py-2 hover:bg-brand-dark disabled:opacity-60"
        >
          {saving ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          onClick={onTest}
          disabled={testing || !form.spreadsheetId || !form.serviceAccountJson}
          className="rounded-md border border-slate-300 text-sm font-medium px-4 py-2 hover:bg-slate-50 disabled:opacity-60"
        >
          {testing ? "Testing…" : "Test Sheet connection"}
        </button>
        <button
          type="button"
          onClick={onTestDrive}
          disabled={driveTesting || !form.driveFolderId || !form.serviceAccountJson}
          className="rounded-md border border-slate-300 text-sm font-medium px-4 py-2 hover:bg-slate-50 disabled:opacity-60"
        >
          {driveTesting ? "Testing…" : "Test Drive folder"}
        </button>
        {savedAt && <span className="text-xs text-emerald-600">Saved.</span>}
      </div>

      {testResult && (
        <div
          className={`rounded-md px-3 py-2 text-sm ${
            testResult.ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
          }`}
        >
          {testResult.ok ? (
            <>
              Connected to <strong>{testResult.title}</strong>. Tabs found:{" "}
              {testResult.sheetNames.join(", ") || "none"}.
              <div className="text-xs text-emerald-600 mt-1">
                Service account: {testResult.email} — make sure this has Editor access.
              </div>
            </>
          ) : (
            testResult.error
          )}
        </div>
      )}

      {driveTestResult && (
        <div
          className={`rounded-md px-3 py-2 text-sm ${
            driveTestResult.ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
          }`}
        >
          {driveTestResult.ok ? (
            <>
              Connected to folder <strong>{driveTestResult.name}</strong>.
              <div className="text-xs text-emerald-600 mt-1">
                Service account: {driveTestResult.email} — make sure this has Editor access.
              </div>
            </>
          ) : (
            driveTestResult.error
          )}
        </div>
      )}

      <div className="border-t border-slate-100 pt-4">
        <h3 className="text-sm font-semibold text-slate-800">Payment reference (UTR) sync</h3>
        <p className="text-xs text-slate-500 mt-1">
          Add a column titled exactly <strong>UTR / Reference</strong> to each of the Sales,
          Commission, and Purchase Register tabs above (the app never creates sheet columns
          itself — your team adds it once). From then on, every payment this app records is
          written there automatically, in order, alongside <strong>Payment History</strong>; and
          typing a reference into that column by hand and running the backfill below pulls it
          back into the matching payment here. Rows also get colored automatically going
          forward — bright green once a bill is fully paid (zero balance), light yellow while
          it&apos;s partially paid.
        </p>
        <div className="flex items-center gap-3 mt-3">
          <button
            type="button"
            onClick={onBackfillPaymentReferences}
            disabled={refBackfilling || !form.spreadsheetId || !form.serviceAccountJson}
            className="rounded-md border border-slate-300 text-sm font-medium px-4 py-2 hover:bg-slate-50 disabled:opacity-60"
          >
            {refBackfilling ? "Running…" : "Backfill payment references"}
          </button>
          <span className="text-xs text-slate-400">
            Pulls hand-typed UTRs from the sheet into the app. Safe to re-run.
          </span>
        </div>
        {refBackfillResult && (
          <div
            className={`rounded-md px-3 py-2 text-sm mt-2 ${
              refBackfillResult.ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
            }`}
          >
            {refBackfillResult.ok
              ? `Checked ${refBackfillResult.invoicesChecked} invoice(s), updated ${refBackfillResult.paymentsUpdated} payment reference(s).`
              : refBackfillResult.error}
          </div>
        )}
      </div>

      <div className="border-t border-slate-100 pt-4">
        <h3 className="text-sm font-semibold text-slate-800">Invoice Copy (Drive link) in the Register sheets</h3>
        <p className="text-xs text-slate-500 mt-1">
          Add a column titled exactly <strong>Invoice Copy</strong> to each of the Sales,
          Commission, and Purchase Register tabs above (same rule as the other columns here —
          the app never creates sheet columns itself, your team adds it once). From then on,
          every Sales, Purchase, or Commission invoice you save writes that invoice/bill&apos;s
          own Drive link into this column automatically — click straight through to the filed
          PDF from the sheet, no need to open the app first. Run the sweep below once to backfill
          it onto every invoice you&apos;d already raised before adding the column.
        </p>
        <div className="flex items-center gap-3 mt-3">
          {resyncLooping ? (
            <button
              type="button"
              onClick={() => {
                resyncStopRef.current = true;
              }}
              className="rounded-md border border-red-300 text-red-600 text-sm font-medium px-4 py-2 hover:bg-red-50"
            >
              Stop
            </button>
          ) : (
            <button
              type="button"
              onClick={onResyncAll}
              disabled={!form.spreadsheetId || !form.serviceAccountJson}
              className="rounded-md border border-slate-300 text-sm font-medium px-4 py-2 hover:bg-slate-50 disabled:opacity-60"
            >
              Backfill Invoice Copy links
            </button>
          )}
          <span className="text-xs text-slate-400">
            Re-syncs every invoice&apos;s row — safe to re-run, and safe to stop/resume any time.
          </span>
        </div>
        {resyncResult && (
          <div
            className={`rounded-md px-3 py-2 text-sm mt-2 ${
              resyncResult.ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
            }`}
          >
            {resyncResult.ok ? (
              <>
                {resyncLooping && "Still going… "}
                {resyncResult.rounds > 1 ? `Over ${resyncResult.rounds} rounds — ` : ""}
                Synced {resyncResult.synced} invoice(s).
                {resyncResult.errors.length > 0 && (
                  <ul className="list-disc pl-4 mt-1">
                    {resyncResult.errors.map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              resyncResult.error
            )}
          </div>
        )}
      </div>

      <div className="border-t border-slate-100 pt-4">
        <h3 className="text-sm font-semibold text-slate-800">Monthly sheet Bill No sync</h3>
        <p className="text-xs text-slate-500 mt-1">
          Every Sales/Commission invoice you save now also scans your monthly tracking tabs
          named like a month and year (e.g. Apr&apos;26, May&apos;26) — in a separate internal
          execution-tracking spreadsheet, not the Register workbook above — for rows whose{" "}
          <strong>Link</strong> matches one of the invoice&apos;s line items, and writes that
          invoice&apos;s number — plus that line item&apos;s own amount, not the invoice total —
          into the row&apos;s <strong>Bill No</strong> column, highlighted yellow. Only tabs from
          April 2026 onward are scanned. A tab missing a Link or Bill No column is skipped
          automatically (your team reshuffles those column sets most months).
        </p>
        <label className="block max-w-md mt-3">
          <span className="block text-xs font-medium text-slate-600 mb-1">
            Monthly tracking spreadsheet ID{" "}
            <span className="font-normal text-slate-400">— must also be shared (Editor) with the service account above</span>
          </span>
          <input
            type="text"
            value={form.monthlyTrackingSpreadsheetId}
            onChange={(e) => set("monthlyTrackingSpreadsheetId", e.target.value)}
            placeholder="The spreadsheet ID from its URL"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
          />
        </label>
        <div className="flex items-center gap-3 mt-3">
          <button
            type="button"
            onClick={onBackfill}
            disabled={backfilling || !form.monthlyTrackingSpreadsheetId || !form.serviceAccountJson}
            className="rounded-md border border-slate-300 text-sm font-medium px-4 py-2 hover:bg-slate-50 disabled:opacity-60"
          >
            {backfilling ? "Running…" : "Backfill already-raised invoices"}
          </button>
          <span className="text-xs text-slate-400">
            One-time catch-up for invoices created before this was added. Safe to re-run.
          </span>
        </div>
        {backfillResult && (
          <div
            className={`rounded-md px-3 py-2 text-sm mt-2 ${
              !backfillResult.ok
                ? "bg-red-50 text-red-700"
                : backfillResult.matched === 0
                ? "bg-amber-50 text-amber-800"
                : "bg-emerald-50 text-emerald-700"
            }`}
          >
            {backfillResult.ok ? (
              <>
                {backfillResult.matched === 0 && <strong>Nothing matched — </strong>}
                Checked {backfillResult.invoicesChecked} invoices ({backfillResult.invoicesWithLinks} had links).
                Matched {backfillResult.invoicesMatched} invoice(s), writing {backfillResult.matched} cell(s).
                {backfillResult.matched === 0 && backfillResult.tabsScanned && (
                  <div className="mt-2 text-xs space-y-1">
                    <div>Tabs scanned: {backfillResult.tabsScanned.join(", ") || "(none qualified)"}</div>
                    <div>Example links from the sheet: {backfillResult.sampleSheetLinks?.join(" | ") || "(none found)"}</div>
                    <div>Example links from your invoices: {backfillResult.sampleInvoiceLinks?.join(" | ") || "(none found)"}</div>
                    {backfillResult.allTabTitles && (
                      <>
                        <div>All tabs the service account can see: {backfillResult.allTabTitles.join(", ") || "(none — check sharing/spreadsheet ID)"}</div>
                        <div>Of those, in the Apr 2026+ scan window: {backfillResult.inScopeTabTitles?.join(", ") || "(none)"}</div>
                        {backfillResult.inScopeTabsMissingHeaders?.map((t) => (
                          <div key={t.title}>
                            &quot;{t.title}&quot; is missing Link/Bill No — its actual headers: {t.headers.join(" | ") || "(empty row 1)"}
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                )}
              </>
            ) : (
              backfillResult.error
            )}
          </div>
        )}
      </div>

      <div className="border-t border-slate-100 pt-4">
        <h3 className="text-sm font-semibold text-slate-800">TDS tracker sheet</h3>
        <p className="text-xs text-slate-500 mt-1">
          Every time you record a creator payment that withholds TDS, a row is appended to{" "}
          <strong>that month&apos;s tab</strong> (e.g. &quot;Nov 2026&quot;) in this separate
          TDS tracker spreadsheet — not the Register workbook above. The tab for the payment&apos;s
          month must already exist (copy a previous month&apos;s tab by hand first — this never
          creates one). The section code is worked out from the TDS rate actually withheld on
          that payment: 10% → 194J, 2% → 194H, 1% → 194C. The Total column written is the TDS
          amount actually withheld on that payment, not the gross bill or the net cash paid. This also
          requires &quot;Enable automatic Sheets sync&quot; above to be turned on. Anything
          missed live (sync was off, failed, or a payment came in through bank-import instead of
          the payment form) is automatically swept up once a day, and you can also trigger that
          sweep immediately below — safe to run any number of times, since a payment already
          written is never written again.
        </p>
        <label className="block max-w-md mt-3">
          <span className="block text-xs font-medium text-slate-600 mb-1">
            TDS tracker spreadsheet ID{" "}
            <span className="font-normal text-slate-400">— must also be shared (Editor) with the service account above</span>
          </span>
          <input
            type="text"
            value={form.tdsSpreadsheetId}
            onChange={(e) => set("tdsSpreadsheetId", e.target.value)}
            placeholder="The spreadsheet ID from its URL"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
          />
        </label>
        <div className="flex items-center gap-3 mt-3">
          <button
            type="button"
            onClick={onTdsCatchUp}
            disabled={tdsCatchingUp || !form.tdsSpreadsheetId || !form.serviceAccountJson}
            className="rounded-md border border-slate-300 text-sm font-medium px-4 py-2 hover:bg-slate-50 disabled:opacity-60"
          >
            {tdsCatchingUp ? "Running…" : "Catch up TDS tracker now"}
          </button>
          <span className="text-xs text-slate-400">Writes any TDS payment not yet in the sheet. Safe to re-run.</span>
        </div>
        {tdsCatchUpResult && (
          <div
            className={`rounded-md px-3 py-2 text-sm mt-2 ${
              !tdsCatchUpResult.ok ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-700"
            }`}
          >
            {tdsCatchUpResult.ok ? (
              <>
                Checked {tdsCatchUpResult.checked} unsynced payment(s), wrote {tdsCatchUpResult.synced} row(s).
                {tdsCatchUpResult.errors.length > 0 && (
                  <div className="mt-1 text-xs space-y-0.5">
                    {tdsCatchUpResult.errors.map((e, i) => (
                      <div key={i}>{e}</div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              tdsCatchUpResult.error
            )}
          </div>
        )}
      </div>

      <div className="border-t border-slate-100 pt-4">
        <h3 className="text-sm font-semibold text-slate-800">Creator bill-submission form → auto Purchase bill</h3>
        <p className="text-xs text-slate-500 mt-1">
          Reads your Google Form&apos;s responses sheet (a different spreadsheet from the
          register one above) — every row, every time, including old submissions from before
          this was set up. For each response with an &quot;Invoice Copy&quot; attachment: if it
          matches a Purchase bill already in the app (by creator name, invoice number, and
          amount — so a renamed or re-saved file still matches), the row is just marked green;
          otherwise the attached bill is downloaded and read the same way the manual Purchase
          bill upload works, a bill is auto-created, and the row is marked green. A row that
          can&apos;t be processed is marked light red, with the reason written into the column
          right after your form&apos;s own last column — clear that cell by hand to ask for a
          retry, otherwise it&apos;s left alone on later runs so one bad row can&apos;t block the
          ones after it. Runs automatically once a day, plus on demand below.
        </p>
        <div className="grid grid-cols-2 gap-4 mt-3">
          <label className="block">
            <span className="block text-xs font-medium text-slate-600 mb-1">Form responses spreadsheet ID</span>
            <input
              value={form.formResponsesSpreadsheetId}
              onChange={(e) => set("formResponsesSpreadsheetId", e.target.value)}
              placeholder="the long ID from that sheet's URL"
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
            />
          </label>
          <label className="block">
            <span className="block text-xs font-medium text-slate-600 mb-1">Tab name</span>
            <input
              value={form.formResponsesSheetName}
              onChange={(e) => set("formResponsesSheetName", e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
            />
          </label>
        </div>
        <label className="block mt-4">
          <span className="block text-xs font-medium text-slate-600 mb-1">
            Mailbox to impersonate for reading attachments
          </span>
          <input
            value={form.formResponsesImpersonate}
            onChange={(e) => set("formResponsesImpersonate", e.target.value)}
            placeholder="business@themangotheory.co"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
          />
          <p className="text-xs text-slate-400 mt-1">
            Needs domain-wide delegation for this service account to include the{" "}
            <code className="bg-slate-100 px-1 rounded">drive.readonly</code> scope (Workspace
            Admin Console → Security → API Controls → Domain-wide Delegation), alongside the
            Gmail scopes already granted there.
          </p>
        </label>
        <div className="flex items-center gap-3 mt-3">
          <button
            type="button"
            onClick={onFormSync}
            disabled={formSyncing || formSyncLooping || !form.formResponsesSpreadsheetId || !form.formResponsesImpersonate}
            className="rounded-md border border-slate-300 text-sm font-medium px-4 py-2 hover:bg-slate-50 disabled:opacity-60"
          >
            {formSyncing ? "Checking…" : "Check now"}
          </button>
          {formSyncLooping ? (
            <button
              type="button"
              onClick={() => {
                formSyncStopRef.current = true;
              }}
              className="rounded-md border border-slate-300 text-sm font-medium px-4 py-2 hover:bg-slate-50"
            >
              Stop
            </button>
          ) : (
            <button
              type="button"
              onClick={onFormSyncAll}
              disabled={formSyncing || !form.formResponsesSpreadsheetId || !form.formResponsesImpersonate}
              className="rounded-md border border-slate-300 text-sm font-medium px-4 py-2 hover:bg-slate-50 disabled:opacity-60"
            >
              Process entire backlog
            </button>
          )}
          <span className="text-xs text-slate-400">
            Checks every row, every time — old submissions included, no manual upload needed.
          </span>
        </div>
        {formSyncResult && (
          <div
            className={`rounded-md px-3 py-2 text-sm mt-2 ${
              formSyncResult.ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
            }`}
          >
            {formSyncResult.ok ? (
              <>
                {formSyncLooping && "Still going… "}
                {formSyncResult.rounds && formSyncResult.rounds > 1 ? `Over ${formSyncResult.rounds} rounds — ` : ""}
                Checked {formSyncResult.checked} row(s) — created {formSyncResult.created}, matched{" "}
                {formSyncResult.matchedExisting} already-existing, flagged {formSyncResult.flagged} for review.
                {formSyncResult.errors.length > 0 && (
                  <ul className="list-disc list-inside mt-1">
                    {formSyncResult.errors.map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              formSyncResult.error
            )}
          </div>
        )}
      </div>

      <div className="border-t border-slate-100 pt-4">
        <h3 className="text-sm font-semibold text-slate-800">Billed to the wrong entity</h3>
        <p className="text-xs text-slate-500 mt-1">
          Every newly-read Purchase bill (manual upload, bulk upload, or the creator form above)
          is automatically checked against who it&apos;s actually addressed/billed to, in case a
          creator bills the wrong one of this business&apos;s entities by mistake — flagged on the
          bill itself if so, never blocked. This is a one-time sweep for bills created{" "}
          <strong>before</strong> that check existed: re-reads each one&apos;s originally uploaded
          file through Gemini just to check who it was billed to. A bill with no stored original
          file can&apos;t be checked this way and is skipped. Safe to re-run any time — a bill
          already checked is never re-read.
        </p>
        <div className="flex items-center gap-3 mt-3">
          {billedToRecheckLooping ? (
            <button
              type="button"
              onClick={() => {
                billedToRecheckStopRef.current = true;
              }}
              className="rounded-md border border-slate-300 text-sm font-medium px-4 py-2 hover:bg-slate-50"
            >
              Stop
            </button>
          ) : (
            <button
              type="button"
              onClick={onBilledToRecheckAll}
              disabled={!form.serviceAccountJson}
              className="rounded-md border border-slate-300 text-sm font-medium px-4 py-2 hover:bg-slate-50 disabled:opacity-60"
            >
              Check past Purchase bills now
            </button>
          )}
          <span className="text-xs text-slate-400">Needs a Gemini API key, set further up in Settings.</span>
        </div>
        {billedToRecheckResult && (
          <div
            className={`rounded-md px-3 py-2 text-sm mt-2 ${
              billedToRecheckResult.ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
            }`}
          >
            {billedToRecheckResult.ok ? (
              <>
                {billedToRecheckLooping && "Still going… "}
                {billedToRecheckResult.rounds > 1 ? `Over ${billedToRecheckResult.rounds} rounds — ` : ""}
                Checked {billedToRecheckResult.checked} bill(s), found {billedToRecheckResult.mismatchesFound}{" "}
                billed to the wrong entity. Skipped {billedToRecheckResult.skippedNoFile} with no stored original
                file to check.
                {billedToRecheckResult.errors.length > 0 && (
                  <ul className="list-disc list-inside mt-1">
                    {billedToRecheckResult.errors.map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              billedToRecheckResult.error
            )}
          </div>
        )}
      </div>
    </form>
  );
}
