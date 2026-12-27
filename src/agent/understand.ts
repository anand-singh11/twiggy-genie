/**
 * Deterministic understanding of one user message: hard constraints (budget, delivery time, diet, allergens, spice),
 * quantities, swaps and intent flags, in English, Hindi and Hinglish. The LLM is used for language and judgement;
 * everything that can be a rule is a rule, which makes the agent testable and the guarantees explainable.
 */
import type { Queryable } from "../server/db";
import { normalizeDiet } from "../server/safety/diet";
import type { Diet } from "../server/safety/types";

export interface Vocabulary {
  /** Words that appear in DISH names. A word that is also a cuisine ("biryani") still counts as a dish. */
  nameTokens: Set<string>;
  /** Dish-name words plus cuisine words. */
  dishTokens: Set<string>;
  cuisines: string[];
}

export type SpiceWord = "mild" | "medium" | "spicy" | "hot";

export interface Parsed {
  raw: string;
  diet?: Diet;
  allergens: string[];
  /** A spending cap in rupees for the whole order. */
  budget?: number;
  maxEta?: number;
  minRating?: number;
  spice?: SpiceWord;
  lessSpicy: boolean;
  moreSpicy: boolean;
  cheaper: boolean;
  cuisine?: string;
  dishTerms: string[];
  tasteWords: string[];
  quantity?: number;
  quantityDelta?: number;
  swapFrom?: string;
  swapTo?: string;
  flags: {
    order: boolean;
    qty: boolean;
    swap: boolean;
    remove: boolean;
    clear: boolean;
    viewCart: boolean;
    track: boolean;
    cancel: boolean;
    usual: boolean;
    greeting: boolean;
    surprise: boolean;
    hungry: boolean;
  };
  hinglish: boolean;
}

const WORD_NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, ek: 1, do: 2, teen: 3, char: 4, paanch: 5, couple: 2 };
const NUM = "(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)";
const num = (s: string): number => (/^\d+$/.test(s) ? Number(s) : (WORD_NUM[s] ?? NaN));

const ALLERGEN_WORDS = "peanuts?|groundnuts?|mungfali|moongphali|nuts?|tree nuts?|cashews?|almonds?|walnuts?|pistachios?|dairy|milk|lactose|eggs?|gluten|wheat|soy|soya|sesame|shellfish|prawns?|shrimps?|fish|mustard|coconut|onions?|garlic|mushrooms?";
const TASTE = ["spicy", "sweet", "sour", "tangy", "crispy", "creamy", "light", "heavy", "healthy", "comfort", "dessert", "desserts", "sweets", "snack", "snacks", "starter", "starters", "breakfast", "lunch", "dinner", "brunch", "soup", "salad", "drink", "beverage", "curry", "rice", "bread", "roll", "wrap", "thali", "protein", "filling", "teekha", "meetha", "chatpata"];
const HINGLISH = /\b(teekha|tikha|meetha|chahiye|chahie|haan|nahi|nahin|kar do|kardo|mujhe|mere liye|bina|thoda|zyada|kam|bhookh|batao|dikhao|bhaiya|yaar|sirf|wala|wali|kitna|kab|kahan|rukko|ruko)\b/;

export function singular(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us")) return w.slice(0, -1);
  return w;
}

const NOT_FOOD = new Set("order get give want need please bring deliver send something anything food dish meal under below within less more than max budget rupees rs inr minutes mins min hour hours arrive arrives arriving delivery delivered quick fast cheap cheapest the and for with without that this from have has can could would you your you're im i'm ive me my some any one two three four five six seven eight nine ten yes not and but also just only like also make change swap replace remove add instead cart basket order orders".split(" "));

export async function buildVocabulary(q: Queryable): Promise<Vocabulary> {
  const dishes = (await q.query<{ name: string }>("select distinct name from dishes")).rows;
  const cuisines = (await q.query<{ c: string }>("select distinct unnest(cuisines) as c from restaurants")).rows.map((r) => r.c);
  const nameTokens = new Set<string>();
  for (const { name } of dishes) {
    for (const w of name.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/)) {
      if (w.length >= 3 && !NOT_FOOD.has(w) && !["style", "special", "family", "royal", "grand", "platter", "chef", "with", "fresh", "house"].includes(w)) nameTokens.add(singular(w));
    }
  }
  const dishTokens = new Set(nameTokens);
  for (const c of cuisines) for (const w of c.toLowerCase().split(/\s+/)) if (w.length >= 3) dishTokens.add(singular(w));
  return { nameTokens, dishTokens, cuisines };
}

const GENERIC_CUISINES = ["indian", "continental", "asian", "fast food", "street food", "healthy"];

export function parseUtterance(raw: string, vocab: Vocabulary): Parsed {
  const text = raw.toLowerCase().normalize("NFKC").replace(/[’‘]/g, "'").replace(/(\d),(\d{3})/g, "$1$2");
  const words = text.replace(/[^a-z0-9₹.\s]/g, " ").split(/\s+/).filter(Boolean);
  const p: Parsed = {
    raw, allergens: [], lessSpicy: false, moreSpicy: false, cheaper: false, dishTerms: [], tasteWords: [],
    flags: { order: false, qty: false, swap: false, remove: false, clear: false, viewCart: false, track: false, cancel: false, usual: false, greeting: false, surprise: false, hungry: false },
    hinglish: HINGLISH.test(text),
  };

  // ── diet ────────────────────────────────────────────────────────────────
  if (/\bjain\b/.test(text)) p.diet = "jain";
  else if (/\b(vegan)\b/.test(text)) {
    p.diet = "veg";
    p.allergens.push("milk", "egg");
  } else if (/\b(eggetarian|egg(?:s)? (?:is|are) (?:fine|ok|okay))\b/.test(text) && !/\bnon[- ]?veg/.test(text)) p.diet = "eggetarian";
  else if (/\b(vegetarian|veggie|pure veg|veg only|only veg|sirf veg|veg hi|veg khana|i'?m veg|i am veg)\b/.test(text) || (/\bveg\b/.test(text) && !/\bnon[- ]?veg\b/.test(text))) p.diet = normalizeDiet("veg") ?? undefined;

  // ── allergens ───────────────────────────────────────────────────────────
  const add = (a: string) => {
    const t = singular(a.trim());
    if (t && !p.allergens.includes(t)) p.allergens.push(t);
  };
  for (const m of text.matchAll(new RegExp(`\\b(?:allergic to|allergy to|allergies to|allergic with|intolerant to|cannot eat|can't eat|cant eat|avoid|no|without|bina|zero)\\s+((?:${ALLERGEN_WORDS})(?:\\s*(?:,|and|or|&|aur)\\s*(?:${ALLERGEN_WORDS}))*)`, "g"))) {
    for (const part of m[1].split(/\s*(?:,|\band\b|\bor\b|&|\baur\b)\s*/)) add(part);
  }
  for (const m of text.matchAll(new RegExp(`\\b(${ALLERGEN_WORDS})\\s+(?:allergy|allergic|free|nahi|nahin)\\b`, "g"))) add(m[1]);
  for (const m of text.matchAll(new RegExp(`\\b(${ALLERGEN_WORDS})[- ]free\\b`, "g"))) add(m[1]);
  for (const m of text.matchAll(/\ballergic to ([a-z][a-z ,&]{2,40})/g)) for (const part of m[1].split(/\s*(?:,|\band\b|&)\s*/)) if (part && part.length < 25 && !/^(i|a|the|my|some)\b/.test(part)) add(part.replace(/\b(but|so|and|i)\b.*$/, "").trim());

  // ── price, ETA, rating ──────────────────────────────────────────────────
  const priceLead = "(?:under|below|less than|within|upto|up to|max(?:imum)?|budget(?: of| is)?|not more than|at most|around|capped at|cap of|only)";
  const rs = "(?:rs\\.?|inr|₹|rupees?)?\\s*";
  const priceRes = [
    new RegExp(`${priceLead}\\s*${rs}(\\d+(?:\\.\\d+)?)(?![\\d.]|\\s*(?:min|mins|minutes|hour|hr|hrs|km|people|persons|plates?|portions?|pieces?))`),
    /(?:₹|rs\.?\s*|inr\s*)(\d+(?:\.\d+)?)(?![\d.])/,
    /(\d+(?:\.\d+)?)\s*(?:rupees?|rs\b|inr\b|₹)/,
  ];
  for (const re of priceRes) {
    const m = re.exec(text);
    if (m) {
      p.budget = Number(m[1]);
      break;
    }
  }
  const etaM = /(?:in|within|under|less than|by|arrives? in|delivered? in|ready in|max(?:imum)?|at most|upto|up to)\s*(\d{1,3})\s*(?:min(?:ute)?s?)\b/.exec(text) ?? /\b(\d{1,3})\s*(?:min(?:ute)?s?)\b/.exec(text);
  if (etaM) p.maxEta = Number(etaM[1]);
  else if (/\b(half an hour|half hour|30 minutes)\b/.test(text)) p.maxEta = 30;
  else if (/\b(?:within |in |under )?(?:an|1|one) hour\b/.test(text)) p.maxEta = 60;
  const ratingM = /(?:rated|rating|stars?)\s*(?:above|over|at least|>=?|of)?\s*(\d(?:\.\d)?)/.exec(text);
  if (ratingM) p.minRating = Number(ratingM[1]);
  else if (/\b(top[- ]rated|highly rated|best rated|well rated)\b/.test(text)) p.minRating = 4;
  if (/\b(cheaper|cheapest|less expensive|lower price|sasta|sasti|budget friendly)\b/.test(text)) p.cheaper = true;

  // ── spice ───────────────────────────────────────────────────────────────
  const lessSpicy = /\b(less spicy|not (?:too |so |very )?spicy|kam (?:teekha|tikha|mirch)|thoda (?:kam )?teekha|milder|mild|non[- ]spicy|no spice|bina mirch|low spice|reduce (?:the )?spice|tone down)\b/.test(text);
  const moreSpicy = /\b(more spicy|spicier|extra spicy|zyada (?:teekha|tikha)|extra hot|hotter|very spicy|really spicy|fiery)\b/.test(text);
  p.lessSpicy = lessSpicy;
  p.moreSpicy = moreSpicy;
  if (lessSpicy) p.spice = "mild";
  else if (/\bmedium(?: spicy| spice)?\b/.test(text) && /spic/.test(text)) p.spice = "medium";
  else if (moreSpicy || /\b(very hot|extra hot)\b/.test(text)) p.spice = "hot";
  else if (/\b(spicy|teekha|tikha|hot and spicy|chatpata|chatpati|fiery|piquant)\b/.test(text)) p.spice = "spicy";

  // ── quantities ──────────────────────────────────────────────────────────
  const qtyRes = [
    new RegExp(`\\b(?:make it|change (?:it |the quantity )?to|set (?:it |the quantity )?to|update (?:it )?to|quantity (?:to|of)|qty|make that|i want|i need|get me|give me|order|want)\\s+${NUM}\\b(?!\\s*(?:rupees|rs|min|mins|minutes|₹|hour))`),
    new RegExp(`\\b${NUM}\\s*(?:x\\b|portions?|plates?|servings?|pieces?|pcs|nos|orders?|bowls?|packs?|full|half)\\b`),
    new RegExp(`\\bfor\\s+${NUM}\\s*(?:people|persons?|of us|guests|friends|adults)\\b`),
    /\b(a couple|couple of|double)\b/,
  ];
  for (const re of qtyRes) {
    const m = re.exec(text);
    if (m) {
      const val = m[1] === "a couple" || m[1] === "couple of" || m[1] === "double" ? 2 : num(m[1]);
      if (Number.isFinite(val) && val >= 1 && val <= 60) {
        p.quantity = val;
        break;
      }
    }
  }
  const delta = /\b(?:add |get |give me |want |need )?(?:(one|1|two|2|another)\s+more|another(?: one)?|one more|ek aur)\b/.exec(text);
  if (delta) p.quantityDelta = delta[1] && /^(two|2)$/.test(delta[1]) ? 2 : 1;
  if (/\b(?:make it|change (?:the )?(?:quantity|qty)|quantity|qty|portions?)\b/.test(text) || p.quantityDelta !== undefined) p.flags.qty = true;
  if (p.quantity !== undefined && /\bmake it\b|\bchange (?:it )?to\b|\bset (?:it )?to\b|\bupdate\b/.test(text)) p.flags.qty = true;

  // ── cart / order intents ────────────────────────────────────────────────
  const swap = /\b(?:swap|replace|switch|substitute|change)\s+(?:out\s+)?(?:the\s+|my\s+|that\s+|this\s+)?(.+?)\s+(?:for|with|to|by|into)\s+(.+)$/.exec(text);
  const instead = /\binstead of\s+(?:the\s+|my\s+)?(.+?)(?:[.,;]|$)/.exec(text);
  if (swap && !/\b(quantity|qty|portions?)\b/.test(swap[1])) {
    p.flags.swap = true;
    p.swapFrom = swap[1].trim();
    p.swapTo = swap[2].trim();
  } else if (instead) {
    p.flags.swap = true;
    p.swapFrom = instead[1].trim();
  } else if (/\b(something else|something different|different (?:one|option|dish)|other option|another option|change (?:the |this )?dish|replace (?:it|this|that)|swap (?:it|this|that))\b/.test(text) || (p.lessSpicy && /\b(swap|replace|change|instead|something)\b/.test(text))) {
    p.flags.swap = true;
  }
  if (/\b(remove|delete|drop|take out|hata|hatao)\b/.test(text) && !/\b(remove (?:the )?(?:peanuts?|nuts?|onions?|garlic))\b/.test(text)) p.flags.remove = true;
  if (/\b(clear|empty|reset)\b.*\b(cart|basket)\b|\bstart over\b|\bnew order\b|\bstart again\b/.test(text)) p.flags.clear = true;
  if (/\b(what'?s|whats|show|view|see|check|list|read)\b.*\b(cart|basket|order so far)\b|\bmy cart\b|\bcart (?:status|total)\b/.test(text)) p.flags.viewCart = true;
  if (p.flags.clear || p.flags.remove) p.flags.viewCart = false; // "clear my cart" is not a request to look at it
  if (/\bcancel\b.*\b(order|delivery)\b|\bcancel it\b|\border cancel\b/.test(text)) p.flags.cancel = true;
  if (!p.flags.cancel && (/\b(track|where(?:'s| is)|status of|order status|how long|when will|kab tak|kahan hai)\b/.test(text) && /\b(order|food|delivery|it|rider|biryani|meal)\b/.test(text))) p.flags.track = true;
  if (/\b(my usual|the usual|usual order|same as (?:last|before)|as always|repeat (?:my )?(?:last )?order|order again|same again)\b/.test(text)) p.flags.usual = true;
  if (/^(?:hi|hello|hey|hii+|hola|namaste|namaskar|good (?:morning|afternoon|evening)|yo|sup)\b[\s!.,?]*(?:genie|there|twiggy)?[\s!.,?]*$/.test(text.trim())) p.flags.greeting = true;
  if (/\b(surprise me|anything|whatever|you (?:choose|pick|decide)|your choice|dealer'?s choice|recommend|suggest|what(?:'s| is) good|what should i (?:eat|order|have))\b/.test(text)) p.flags.surprise = true;
  if (/\b(hungry|bhook|bhookh|starving|famished|craving)\b/.test(text)) p.flags.hungry = true;
  if (/\b(order|get me|i want|i need|give me|bring|deliver|send|feed me|eat|food|dinner|lunch|breakfast|snack|chahiye|mangwa|mangao|khana)\b/.test(text)) p.flags.order = true;

  // ── dish / cuisine terms from the real catalogue vocabulary ───────────────
  const lower = text;
  const cuisine = [...vocab.cuisines, ...GENERIC_CUISINES].sort((a, b) => b.length - a.length).find((c) => new RegExp(`\\b${c.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(lower));
  if (cuisine) p.cuisine = cuisine;
  const seen = new Set<string>();
  const stripped = new Set((p.cuisine ?? "").toLowerCase().split(/\s+/));
  for (const w of words) {
    const s = singular(w);
    if (s.length < 3 || NOT_FOOD.has(w) || NOT_FOOD.has(s) || seen.has(s) || (stripped.has(s) && !vocab.nameTokens.has(s)) || /^\d/.test(s)) continue;
    if (p.allergens.some((a) => singular(a) === s) || ["veg", "vegetarian", "jain", "vegan", "spicy", "mild", "hot", "medium"].includes(s)) continue;
    if (vocab.nameTokens.has(s)) {
      seen.add(s);
      p.dishTerms.push(s);
    }
  }
  p.tasteWords = words.filter((w) => TASTE.includes(w));
  // "2 dosas", "three biryanis": a number directly before a food word is a quantity
  if (p.quantity === undefined) {
    for (const m of text.matchAll(new RegExp(`\\b${NUM}\\s+(?:of\\s+)?([a-z]+)`, "g"))) {
      const noun = singular(m[2]);
      const n = num(m[1]);
      if ((vocab.dishTokens.has(noun) || p.dishTerms.includes(noun)) && Number.isFinite(n) && n >= 1 && n <= 60) {
        p.quantity = n;
        break;
      }
    }
  }
  return p;
}

export interface TurnContext {
  cartEmpty: boolean;
  hasPending: boolean;
}

/**
 * One clarifying question is asked only when the user clearly wants to order but gave nothing to search for
 * (no dish, cuisine, taste, meal, "surprise me" or "my usual"). A request with any usable direction is acted on.
 */
export function needsClarification(p: Parsed, ctx: TurnContext): boolean {
  const f = p.flags;
  if (f.track || f.cancel || f.viewCart || f.remove || f.clear || f.greeting) return false;
  if (!ctx.cartEmpty && (f.swap || f.qty || p.quantity !== undefined || p.cheaper || p.lessSpicy || p.moreSpicy || p.budget !== undefined || p.maxEta !== undefined)) return false;
  const content = p.dishTerms.length > 0 || !!p.cuisine || !!p.spice || p.tasteWords.length > 0 || f.usual || f.surprise;
  if (content) return false;
  const orderish = f.order || f.hungry || p.budget !== undefined || p.maxEta !== undefined || !!p.diet || p.allergens.length > 0;
  return orderish;
}

export const CLARIFY_TEXT = {
  en: "What are you in the mood for? Give me a dish or cuisine (say biryani, dosa, North Indian, noodles) or a taste (spicy, light, sweet) and I'll find options that fit your diet and allergies. Add a budget or delivery time if you have one.",
  hi: "Aap kya khana chahenge? Koi dish ya cuisine batayein (jaise biryani, dosa, North Indian, noodles) ya taste (teekha, light, meetha). Budget ya delivery time ho to woh bhi bata dein, main aapki diet aur allergies ke hisaab se options dhoondh dungi.",
};

export const SUGGESTIONS = ["Something spicy", "Biryani", "North Indian", "Surprise me"];
