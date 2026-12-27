/** Shared text helpers for the keyword heuristics. */

/** Remove "gluten-free", "no peanuts", "without egg", "free from dairy" so negations never trigger a match. */
export function stripNegations(input: string): string {
  return input
    .toLowerCase()
    .replace(/\b[a-z]+[- ]?free\b/g, " ")
    .replace(/\b(?:egg|meat|fish|dairy|gluten|nut|peanut|soy|onion|garlic)less\b/g, " ")
    .replace(/\b(?:no|without|free (?:from|of)|zero|excluding|except|sans)\s+(?:added\s+)?[a-z]+(?:\s+[a-z]+)?/g, " ");
}

export function dishText(d: { name: string; description?: string | null; category?: string | null }): string {
  return [d.name, d.description ?? "", d.category ?? ""].join(" . ");
}

export function firstMatch(re: RegExp, text: string): string | null {
  const m = re.exec(text);
  return m ? m[0] : null;
}
