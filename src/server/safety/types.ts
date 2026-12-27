export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export const DIETS: readonly Diet[] = ["veg", "jain", "eggetarian", "nonveg"] as const;

/** Higher = stricter. A request may only ever move UP this ladder, never down. */
export const DIET_STRICTNESS: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

export const DIET_LABEL: Record<Diet, string> = {
  veg: "vegetarian",
  jain: "Jain",
  eggetarian: "eggetarian",
  nonveg: "non-vegetarian",
};

/** Everything the safety engine needs to know about a dish. Nothing else is trusted. */
export interface DishFacts {
  id: string;
  name: string;
  description?: string | null;
  category?: string | null;
  isVeg: boolean | null;
  isEgg: boolean | null;
  isJain: boolean | null;
  /** null means "never verified": that is NOT the same as "contains nothing". */
  allergens: string[] | null;
  isAvailable: boolean;
}

export type ViolationCode =
  | "ALLERGEN_CONFLICT" //   structured data lists an allergen the user avoids
  | "ALLERGEN_SUSPECTED" //  structured data is silent but the dish text mentions one
  | "ALLERGEN_UNVERIFIED" // allergen data missing and the user has allergens
  | "DIET_CONFLICT"
  | "DIET_UNVERIFIED"
  | "DATA_CONFLICT" //       flags and text disagree (e.g. flagged veg, named chicken)
  | "UNAVAILABLE";

export interface Violation {
  code: ViolationCode;
  message: string;
  allergen?: string;
}

export interface Verdict {
  eligible: boolean;
  violations: Violation[];
  warnings: string[];
}

export interface Constraints {
  diet: Diet;
  /** Raw user strings; canonicalised inside the engine. */
  allergens: string[];
}
