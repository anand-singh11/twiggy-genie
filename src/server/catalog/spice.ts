/**
 * Spice is stored on the dataset's own scale (0-5, 0-3, ...). Everything user-facing uses a normalised
 * six-step vocabulary so "spicy" means the same thing whatever the source scale was.
 */
export type SpiceLabel = "none" | "mild" | "medium" | "spicy" | "hot" | "extra_hot";
export type SpiceFilter = "mild" | "medium" | "spicy" | "hot";

const LABELS: SpiceLabel[] = ["none", "mild", "medium", "spicy", "hot", "extra_hot"];

/** 0..5 normalised heat. */
export function normSpice(level: number | null, scaleMax: number): number | null {
  if (level === null) return null;
  return Math.max(0, Math.min(5, Math.round((level * 5) / Math.max(1, scaleMax))));
}

export function spiceLabel(level: number | null, scaleMax: number): SpiceLabel | null {
  const n = normSpice(level, scaleMax);
  return n === null ? null : LABELS[n];
}

/** mild: 0-1 · medium: 2 · spicy: 3 and above · hot: 4 and above */
export function matchesSpice(level: number | null, scaleMax: number, want: SpiceFilter): boolean {
  const n = normSpice(level, scaleMax);
  if (n === null) return false;
  if (want === "mild") return n <= 1;
  if (want === "medium") return n === 2;
  if (want === "spicy") return n >= 3;
  return n >= 4;
}
