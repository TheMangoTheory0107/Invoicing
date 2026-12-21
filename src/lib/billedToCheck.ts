// This business operates two legal entities at the same address — a proprietorship and the LLP
// it now actually invoices as — and a creator occasionally still bills the old proprietorship
// by mistake. GSTIN is the reliable signal (the two entities' GSTINs never overlap, unlike the
// shared address), so it's checked first; the name is only a fallback for a bill where the
// GSTIN wasn't readable at all, since OCR/extraction text is looser than a 15-character code.
export interface BilledToCheckResult {
  mismatch: boolean;
  detected: string | null;
}

function normalizeGstin(gstin: string): string {
  return gstin.trim().toUpperCase().replace(/\s+/g, "");
}

export function checkBilledToEntity(
  extracted: { billedToName?: string; billedToGstin?: string },
  ourGstin: string,
  ourCompanyName: string
): BilledToCheckResult {
  const billedToGstin = extracted.billedToGstin?.trim() || "";
  const billedToName = extracted.billedToName?.trim() || "";

  if (billedToGstin) {
    const mismatch = !!ourGstin && normalizeGstin(billedToGstin) !== normalizeGstin(ourGstin);
    return {
      mismatch,
      detected: mismatch ? `${billedToName || "Unknown"} (GSTIN ${billedToGstin})` : null,
    };
  }

  // No GSTIN on the bill at all — fall back to a loose name match rather than skipping the
  // check entirely, but only flag a clear mismatch (the name doesn't even contain ours), not an
  // inconclusive "couldn't tell" case.
  if (billedToName && ourCompanyName) {
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
    const mismatch = !norm(billedToName).includes(norm(ourCompanyName)) && !norm(ourCompanyName).includes(norm(billedToName));
    return { mismatch, detected: mismatch ? billedToName : null };
  }

  // Neither signal present on the bill — nothing to compare, so don't speculatively flag it.
  return { mismatch: false, detected: null };
}
