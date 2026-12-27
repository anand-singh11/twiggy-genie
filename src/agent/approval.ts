/**
 * Does this message approve (or reject) the order preview that is waiting?
 *
 * This is deliberately NOT an LLM decision: "yes" is the user's authorisation to spend money, so it is judged by
 * a small deterministic classifier. Anything with a change request, a hesitation or an unknown word is "none",
 * which routes it to the agent as an ordinary message (and the old preview stays unplaced).
 */
export type Approval = "approve" | "reject" | "none";

const PHRASES: Array<[RegExp, string]> = [
  // Negated actions are resolved FIRST, so "don't place it" can never be read as "place it".
  [/\b(?:don t|dont|do not|never|not|no|mat)\s+(?:place|order|confirm|proceed|do it|go ahead|karo|kar)\b(?:\s+(?:it|the order|this|that|now))?/g, "no"],
  [/\b(sure thing|of course)\b/g, "yes"],
  [/\b(go ahead|go for it|lets go|let s go|place it|place the order|place order|order it|do it|looks good|sounds good|that works|works for me|kar do|kardo|place kar do|order kar do|theek hai|thik hai|ok done|all good)\b/g, "yes"],
  [/\b(never mind|nevermind|forget it|not now|leave it|rehne do|rehne de|mat karo|don t|dont|do not)\b/g, "no"],
];

const APPROVE = new Set(["yes", "y", "yeah", "yep", "yup", "ya", "yea", "yess", "yesss", "sure", "ok", "okay", "okey", "kk", "confirm", "confirmed", "proceed", "absolutely", "definitely", "agreed", "approve", "approved", "accept", "done", "haan", "han", "ha", "haa", "hanji", "haanji", "bilkul", "sahi", "perfect"]);
const FILLER = new Set(["please", "pls", "plz", "now", "it", "the", "this", "that", "order", "and", "then", "thanks", "thank", "you", "great", "awesome", "cool", "nice", "good", "fine", "kindly", "ji", "yaar", "bhai", "bro", "total", "is", "right", "correct", "do", "kar", "karo", "de", "dena", "genie", "i", "approve", "will", "ill", "am", "sure", "totally", "just", "go", "ahead", "place"]);
const BLOCK = new Set(["no", "not", "nope", "nah", "but", "wait", "hold", "however", "instead", "change", "actually", "also", "add", "remove", "swap", "replace", "make", "cancel", "nahi", "nahin", "mat", "ruko", "ruk", "rukiye", "more", "less", "another", "different", "edit", "modify", "wrong", "expensive", "cheaper", "extra", "plus", "with", "without", "minus", "only", "what", "why", "how", "which", "when", "where", "who", "can", "could", "would", "should", "does", "is", "are"]);
const REJECT = new Set(["no", "nope", "nah", "cancel", "stop", "abort", "nahi", "nahin", "mat", "never"]);
const CHANGE_WORDS = new Set(["add", "remove", "swap", "replace", "make", "change", "instead", "more", "less", "another", "different", "cheaper", "also", "but", "with", "without"]);

function tokens(text: string): string[] {
  let t = text.toLowerCase().normalize("NFKC").replace(/[’']/g, " ").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  for (const [re, to] of PHRASES) t = t.replace(re, ` ${to} `);
  return t.split(" ").filter(Boolean);
}

export function classifyApproval(text: string): Approval {
  const t = tokens(text);
  if (t.length === 0 || t.length > 8) return "none";

  const hasReject = t.some((w) => REJECT.has(w));
  const hasChange = t.some((w) => CHANGE_WORDS.has(w));
  if (hasReject && !hasChange && t.every((w) => REJECT.has(w) || FILLER.has(w) || w === "order" || w === "it" || w === "my" || w === "the" || w === "this" || w === "please" || w === "thanks")) return "reject";
  if (hasReject) return "none";

  if (t.some((w) => BLOCK.has(w) && !FILLER.has(w))) return "none";
  const hasCore = t.some((w) => APPROVE.has(w));
  if (!hasCore) return "none";
  return t.every((w) => APPROVE.has(w) || FILLER.has(w)) ? "approve" : "none";
}
