export function formatINR(value: number | string): string {
  const n = typeof value === "string" ? parseFloat(value) : value;
  if (!isFinite(n)) return "0";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(n);
}

// The label to show for a party (client/creator) in lists and pickers — the nickname when one's
// set, since that's the whole point of it (easier to recognize than the registered legal name),
// falling back to the registered name otherwise. Never used for what actually prints on an
// invoice/bill — those always use the registered name directly.
export function partyLabel(p: { name: string; nickname?: string | null }): string {
  return p.nickname?.trim() || p.name;
}

export function toNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") return parseFloat(value) || 0;
  if (value && typeof value === "object" && "toNumber" in value) {
    return (value as { toNumber: () => number }).toNumber();
  }
  return 0;
}
