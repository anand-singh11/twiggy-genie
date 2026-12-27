import type { Diet, DishFacts, Violation } from "./types";
import { DIET_LABEL, DIET_STRICTNESS } from "./types";
import { dishText, firstMatch, stripNegations } from "./text";

const MEAT =
  /\b(chicken|mutton|lamb|goat|beef|pork|bacon|ham|sausages?|salami|pepperoni|keema|gosht|murgh|tangdi|turkey|duck|meatballs?|meat|steak|ribs?|liver|bhuna gosht)\b/;
const FISH =
  /\b(fish|prawns?|shrimps?|crabs?|lobsters?|squid|calamari|oysters?|clams?|mussels?|salmon|tuna|pomfret|rohu|hilsa|bombil|surmai|anchov(?:y|ies)|sardines?|mackerel|basa|bhetki|catla|kingfish|seafood)\b/;
const EGG = /\b(eggs?|omelettes?|omelets?|anda|egg ?(?:curry|roll|bhurji))\b/;
const JAIN_ROOT = /\b(onions?|garlic|potato(?:es)?|aloo|carrots?|gajar|beetroot|radish|mooli|turnip|ginger|sweet potato|shakarkand|mushrooms?)\b/;

export function stricter(a: Diet, b: Diet): Diet {
  return DIET_STRICTNESS[a] >= DIET_STRICTNESS[b] ? a : b;
}

export function normalizeDiet(raw: unknown): Diet | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase().replace(/[_\s]+/g, "-");
  if (["veg", "vegetarian", "pure-veg", "pure-vegetarian", "veggie"].includes(s)) return "veg";
  if (["nonveg", "non-veg", "non-vegetarian", "nonvegetarian", "non-veggie", "omnivore", "any", "none"].includes(s)) return "nonveg";
  if (["jain", "jain-friendly", "jain-veg"].includes(s)) return "jain";
  if (["eggetarian", "egg", "ovo-vegetarian", "ovo", "egg-veg", "eggitarian"].includes(s)) return "eggetarian";
  return null;
}

export function checkDiet(diet: Diet, dish: DishFacts): { violations: Violation[]; warnings: string[] } {
  const violations: Violation[] = [];
  const warnings: string[] = [];
  if (diet === "nonveg") return { violations, warnings };

  const text = stripNegations(dishText(dish));
  const meat = firstMatch(MEAT, text) ?? firstMatch(FISH, text);
  const egg = firstMatch(EGG, text);
  const label = DIET_LABEL[diet];

  const push = (code: Violation["code"], message: string) => violations.push({ code, message });

  if (diet === "veg" || diet === "jain") {
    if (dish.isVeg === null) push("DIET_UNVERIFIED", `Vegetarian status is not verified, so it cannot be confirmed ${label}.`);
    else if (dish.isVeg === false) push("DIET_CONFLICT", `Non-vegetarian, so it does not fit a ${label} diet.`);
    else {
      if (meat) push("DATA_CONFLICT", `Flagged vegetarian but the name mentions "${meat}", so it is excluded to be safe.`);
      if (dish.isEgg === true || egg) push("DIET_CONFLICT", `Contains egg, so it does not fit a ${label} diet.`);
    }
    if (diet === "jain") {
      if (dish.isJain === null) push("DIET_UNVERIFIED", "Jain suitability is not verified for this dish.");
      else if (dish.isJain === false) push("DIET_CONFLICT", "Not marked Jain-friendly.");
      else {
        const root = firstMatch(JAIN_ROOT, text);
        if (root) warnings.push(`Marked Jain-friendly, but the name mentions "${root}"; confirm with the restaurant.`);
      }
    }
    return { violations, warnings };
  }

  // eggetarian: vegetarian food plus egg, but never meat or fish
  if (meat) {
    push("DIET_CONFLICT", `Contains ${meat}, which an eggetarian diet excludes.`);
  } else if (dish.isVeg === true) {
    // fine
  } else if (dish.isVeg === false) {
    const eggBased = dish.isEgg === true || !!egg;
    if (!eggBased) push("DIET_CONFLICT", "Non-vegetarian and not egg-based, so it does not fit an eggetarian diet.");
  } else {
    push("DIET_UNVERIFIED", "Vegetarian status is not verified, so it cannot be confirmed eggetarian.");
  }
  return { violations, warnings };
}
