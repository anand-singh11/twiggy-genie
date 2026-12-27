import type { Violation } from "./types";
import { dishText, firstMatch, stripNegations } from "./text";

/**
 * Allergen taxonomy. Two nodes conflict when they are equal or one is an
 * ancestor of the other: a user avoiding "cashew" cannot safely eat a dish that
 * merely lists "tree nuts", and a user avoiding "nuts" must avoid "almond".
 */
const PARENT: Record<string, string> = {
  peanuts: "nuts",
  tree_nuts: "nuts",
  almond: "tree_nuts",
  cashew: "tree_nuts",
  walnut: "tree_nuts",
  pistachio: "tree_nuts",
  hazelnut: "tree_nuts",
  pecan: "tree_nuts",
  macadamia: "tree_nuts",
  brazil_nut: "tree_nuts",
  pine_nut: "tree_nuts",
  wheat: "gluten",
  barley: "gluten",
  rye: "gluten",
  crustacean: "shellfish",
  mollusc: "shellfish",
};

const SYNONYMS: Record<string, string> = {
  peanut: "peanuts", groundnut: "peanuts", "ground nut": "peanuts", moongphali: "peanuts", mungfali: "peanuts", "monkey nut": "peanuts",
  nut: "nuts", "tree nut": "tree_nuts", treenut: "tree_nuts",
  almond: "almond", badam: "almond", cashew: "cashew", kaju: "cashew", walnut: "walnut", akhrot: "walnut",
  pistachio: "pistachio", pista: "pistachio", hazelnut: "hazelnut", pecan: "pecan", macadamia: "macadamia",
  "brazil nut": "brazil_nut", "pine nut": "pine_nut", chilgoza: "pine_nut",
  milk: "milk", dairy: "milk", lactose: "milk", "dairy product": "milk", "cow milk": "milk",
  egg: "egg", anda: "egg",
  wheat: "wheat", gluten: "gluten", barley: "barley", rye: "rye", atta: "wheat", maida: "wheat",
  soy: "soy", soya: "soy", soybean: "soy",
  fish: "fish", shellfish: "shellfish", crustacean: "crustacean", prawn: "crustacean", shrimp: "crustacean", crab: "crustacean", lobster: "crustacean",
  mollusc: "mollusc", mollusk: "mollusc", oyster: "mollusc", clam: "mollusc", mussel: "mollusc", squid: "mollusc", calamari: "mollusc", scallop: "mollusc",
  sesame: "sesame", til: "sesame", gingelly: "sesame",
  mustard: "mustard", sarson: "mustard", celery: "celery", sulphite: "sulphites", sulfite: "sulphites", lupin: "lupin",
  coconut: "coconut", nariyal: "coconut",
};

/** Words that describe a keyword hit for a node itself (specific terms). */
const KEYWORDS: Record<string, RegExp> = {
  peanuts: /\b(peanuts?|groundnuts?|moongphali|mungfali|satay)\b/,
  almond: /\b(almonds?|badam|marzipan)\b/,
  cashew: /\b(cashews?|kaju)\b/,
  walnut: /\b(walnuts?|akhrot)\b/,
  pistachio: /\b(pistachios?|pista)\b/,
  hazelnut: /\b(hazelnuts?|nutella|praline)\b/,
  pecan: /\bpecans?\b/,
  macadamia: /\bmacadamias?\b/,
  brazil_nut: /\bbrazil ?nuts?\b/,
  pine_nut: /\b(pine ?nuts?|chilgoza)\b/,
  milk: /\b(milk|dairy|paneer|cheese|curd|dahi|yogh?urt|ghee|butter|buttermilk|cream|malai|khoya|mawa|rabri|rabdi|kheer|payasam|lassi|raita|kulfi|shrikhand|basundi|rasmalai|rasgulla|gulab jamun|whey|custard|mozzarella|cheddar|parmesan|feta|ricotta|makhani|ice ?cream)\b/,
  egg: /\b(eggs?|omelettes?|omelets?|anda|mayonnaise|mayo|meringue|frittata)\b/,
  wheat: /\b(wheat|atta|maida|naan|roti|chapati|paratha|bread|bun|pav|pasta|noodles?|pizza|burger|sandwich|kulcha|puri|bhatura|samosa|semolina|suji|rava|couscous|biscuit|cake|pastry|croissant|waffle|pancake)\b/,
  barley: /\b(barley|malt)\b/,
  rye: /\brye\b/,
  soy: /\b(soy|soya|soybeans?|tofu|tempeh|edamame|miso|soya chunks?|soya chaap|meal maker)\b/,
  fish: /\b(fish|salmon|tuna|pomfret|rohu|hilsa|bombil|surmai|anchov(?:y|ies)|sardines?|mackerel|basa|bhetki|catla|kingfish|seafood)\b/,
  crustacean: /\b(prawns?|shrimps?|crabs?|lobsters?|crayfish|langoustine)\b/,
  mollusc: /\b(oysters?|clams?|mussels?|squid|calamari|scallops?|octopus|cuttlefish)\b/,
  sesame: /\b(sesame|til|tahini|gingelly)\b/,
  mustard: /\b(mustard|sarson|kasundi)\b/,
  celery: /\bcelery\b/,
  lupin: /\blupin\b/,
  sulphites: /\b(sulphites?|sulfites?)\b/,
  coconut: /\b(coconut|nariyal|copra)\b/,
};

/** Generic terms that only matter when a user avoids a *more specific* child allergen. */
const UMBRELLA: Record<string, RegExp> = {
  nuts: /\b(nuts?|dry ?fruits?|mixed nuts)\b/,
  tree_nuts: /\btree ?nuts?\b/,
  gluten: /\bgluten\b/,
  shellfish: /\bshellfish\b/,
};

export const ALLERGEN_LABEL: Record<string, string> = {
  peanuts: "peanuts", nuts: "nuts", tree_nuts: "tree nuts", milk: "dairy", egg: "egg", wheat: "wheat", gluten: "gluten",
  soy: "soy", fish: "fish", shellfish: "shellfish", crustacean: "crustaceans", mollusc: "molluscs", sesame: "sesame",
  mustard: "mustard", celery: "celery", sulphites: "sulphites", lupin: "lupin", coconut: "coconut", brazil_nut: "brazil nuts", pine_nut: "pine nuts",
};

export function labelOf(id: string): string {
  if (id.startsWith("custom:")) return id.slice(7);
  return ALLERGEN_LABEL[id] ?? id;
}

function normalise(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[_\-/]+/g, " ")
    .replace(/\b(allergy|allergic|allergies|intolerance|intolerant|to|free|avoid|no)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function singular(s: string): string {
  if (s.length > 3 && s.endsWith("ies")) return `${s.slice(0, -3)}y`;
  if (s.length > 3 && s.endsWith("s") && !s.endsWith("ss")) return s.slice(0, -1);
  return s;
}

/** Map any user/dataset allergen string to canonical ids. Unknown strings become `custom:<term>`. */
export function canonicalizeAllergen(raw: string): string[] {
  const n = normalise(raw);
  if (!n || ["none", "nil", "na", "n a", "null", "no allergens"].includes(n)) return [];
  const direct = SYNONYMS[n] ?? SYNONYMS[singular(n)];
  if (direct) return [direct];
  // "peanuts and sesame" / "milk, egg" typed into a single field
  const parts = n.split(/\s*(?:,|;|\band\b|&|\bor\b)\s*/).filter(Boolean);
  if (parts.length > 1) return [...new Set(parts.flatMap((p) => canonicalizeAllergen(p)))];
  return [`custom:${singular(n)}`];
}

export function canonicalizeAll(list: readonly string[]): string[] {
  return [...new Set(list.flatMap(canonicalizeAllergen))];
}

function ancestors(id: string): string[] {
  const out: string[] = [];
  let cur = PARENT[id];
  while (cur) {
    out.push(cur);
    cur = PARENT[cur];
  }
  return out;
}

function descendants(id: string): string[] {
  return Object.keys(PARENT).filter((child) => ancestors(child).includes(id));
}

/** Equal, or one is an ancestor of the other (conservative in both directions). */
export function related(a: string, b: string): boolean {
  return a === b || ancestors(a).includes(b) || ancestors(b).includes(a);
}

function textHit(userAllergen: string, rawText: string): string | null {
  const text = stripNegations(
    rawText
      .toLowerCase()
      .replace(/\b(?:coconut|almond|soy|oat|rice|cashew)\s+(?:milk|cream|butter)\b/g, " ")
      .replace(/\b(?:peanut|almond|cashew|nut|shea|cocoa|cacao|apple)\s+butter\b/g, userAllergen === "peanuts" ? "peanut" : " "),
  );
  if (userAllergen.startsWith("custom:")) {
    const term = userAllergen.slice(7);
    if (!term) return null;
    const re = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}s?\\b`);
    return firstMatch(re, text);
  }
  const own = KEYWORDS[userAllergen];
  if (own) {
    const m = firstMatch(own, text);
    if (m) return m;
  }
  for (const child of descendants(userAllergen)) {
    const re = KEYWORDS[child];
    const m = re && firstMatch(re, text);
    if (m) return m;
  }
  for (const up of ancestors(userAllergen)) {
    const re = UMBRELLA[up];
    const m = re && firstMatch(re, text);
    if (m) return m;
  }
  const umb = UMBRELLA[userAllergen];
  return umb ? firstMatch(umb, text) : null;
}

export interface AllergenCheckInput {
  name: string;
  description?: string | null;
  category?: string | null;
  allergens: string[] | null;
}

export function checkAllergens(
  userAllergens: readonly string[],
  dish: AllergenCheckInput,
  mode: "block" | "warn" = "block",
): { violations: Violation[]; warnings: string[] } {
  const violations: Violation[] = [];
  const warnings: string[] = [];
  const mine = canonicalizeAll(userAllergens);
  if (mine.length === 0) return { violations, warnings };

  if (dish.allergens === null) {
    violations.push({
      code: "ALLERGEN_UNVERIFIED",
      message: `Allergen information for this dish is not verified, so it cannot be confirmed free of ${mine.map(labelOf).join(", ")}.`,
    });
  }

  const declared = canonicalizeAll(dish.allergens ?? []);
  const flagged = new Set<string>();
  for (const u of mine) {
    const hit = declared.find((d) => related(u, d));
    if (hit) {
      flagged.add(u);
      violations.push({
        code: "ALLERGEN_CONFLICT",
        allergen: u,
        message: `Contains ${labelOf(hit)}, which you avoid (${labelOf(u)}).`,
      });
    }
  }

  const text = dishText(dish);
  for (const u of mine) {
    if (flagged.has(u)) continue;
    const hit = textHit(u, text);
    if (hit) {
      const message = `The dish text mentions "${hit}", which may contain ${labelOf(u)}, and the listed allergens do not clear it.`;
      if (mode === "block") violations.push({ code: "ALLERGEN_SUSPECTED", allergen: u, message });
      else warnings.push(message);
    }
  }
  return { violations, warnings };
}
