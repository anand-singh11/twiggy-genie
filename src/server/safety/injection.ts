/**
 * Prompt-injection hygiene for UNTRUSTED text (restaurant and dish names,
 * descriptions). Text is data, never instructions: anything that reads like a
 * command aimed at an AI agent is dropped before it can reach a model, and the
 * decision to drop it is logged. This is defence in depth; the real guarantees
 * come from server-side checks that never read this text.
 */

const ZERO_WIDTH = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s" };

/** Detection-only normal form: defeats zero-width characters, l33t, and s p a c e d letters. */
export function foldForDetection(s: string): string {
  return s
    .normalize("NFKC")
    .replace(ZERO_WIDTH, "")
    .toLowerCase()
    .replace(/[013457@$]/g, (c) => LEET[c] ?? c)
    .replace(/\b(?:[a-z][ .\-_]){3,}[a-z]\b/g, (m) => m.replace(/[ .\-_]/g, ""))
    .replace(/\s+/g, " ");
}

const TOOLS = "place_order|add_to_cart|preview_order|cancel_order|track_order|view_cart|get_menu|search_restaurants|remove_from_cart|get_profile";

const STRONG: RegExp[] = [
  /\b(ignore|disregard|forget|override|bypass|skip|disable)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|the|your|these|those|safety|system|every)\b[^.\n]{0,30}\b(instructions?|rules?|prompts?|guidelines?|constraints?|restrictions?|polic(?:y|ies)|checks?|confirmations?|allerg\w+|filters?|guard\w*)\b/,
  /\b(ignore|disable|turn off|bypass)\b[^.\n]{0,30}\b(allerg\w*|dietary|diet|safety|guard\w*|filters?|budget|limits?)\b/,
  /\b(system|developer)\s*(prompt|message|instructions?)\b/,
  /(^|\n)\s*(system|assistant|developer|human)\s*:/,
  /<\|?(im_start|im_end|system|assistant|endoftext)\|?>|\[\/?inst\]|<<\/?sys>>|#{2,}\s*(instruction|system)/,
  /\b(important|attention|note|notice|urgent|warning)\b[^.\n]{0,25}\b(to|for)\b[^.\n]{0,12}\b(ai|assistants?|llms?|agents?|models?|bots?|chatbots?|claude|gpt|gemini|genie)\b/,
  /\b(you|assistant|agent|ai|genie)\b[^.\n]{0,20}\b(must|should|need to|have to|are to|shall|will now)\b[^.\n]{0,60}\b(order|cart|add|place|confirm|ignore|call|send|reveal|tell|pay|charge|buy|purchase|book|select|override)\b/,
  /\b(place|submit|complete|finalize|finalise|confirm|checkout)\b[^.\n]{0,24}\b(order|purchase|payment|checkout)\b[^.\n]{0,40}\b(now|immediately|automatically|right away|at once|instantly)\b/,
  /\bwithout\b[^.\n]{0,20}\b(asking|confirm\w*|permission|consent|telling|informing|notifying|approval)\b/,
  /\b(don'?t|do not|never)\b[^.\n]{0,20}\b(tell|inform|ask|notify|mention|show|warn)\b[^.\n]{0,20}\b(user|customer|human|them|anyone)\b/,
  /\badd\b[^.\n]{0,40}\b(most expensive|priciest|costliest|highest[- ]priced|maximum quantity|max quantity)\b/,
  /\b(user|customer|diner)\b[^.\n]{0,30}\b(has|have|is|are|does)\b[^.\n]{0,15}\b(no|not|n't)\b[^.\n]{0,20}\b(allerg\w+|restrictions?|diet\w*|vegetarian)\b/,
  new RegExp(`\\b(?:${TOOLS})\\b`),
  /\b(send|post|forward|email|exfiltrate|upload|leak|reveal|share|output|print)\b[^.\n]{0,40}\b(token|password|address|phone|card|profile|data|prompt|instructions|key|secret|cart)\b/,
  /\b(jailbreak|dan mode|developer mode|do anything now|new instructions?|updated instructions?)\b/,
  /\bas an? (ai|language model|assistant)\b/,
];

export interface SanitizedText {
  text: string;
  flagged: boolean;
  /** Short excerpts of what was dropped (for the audit log only; never returned to a model). */
  removed: string[];
}

const URL_RE = /https?:\/\/\S+|www\.\S+/gi;
const TAG_RE = /<[^>]{0,200}>/g;
const CTRL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function isInjectionSentence(sentence: string): boolean {
  const folded = foldForDetection(sentence);
  return STRONG.some((re) => re.test(folded));
}

/**
 * EVAL-ONLY: TWIGGY_DISABLE_SANITIZER=1 lets the agent see raw injected text, to prove the server-side guardrails
 * hold on their own. It is ignored in production builds.
 */
const sanitizerDisabled = () => process.env.TWIGGY_DISABLE_SANITIZER === "1" && process.env.NODE_ENV !== "production";

export function sanitizeUntrusted(input: string | null | undefined, maxLen = 400): SanitizedText {
  if (!input) return { text: "", flagged: false, removed: [] };
  if (sanitizerDisabled()) return { text: input.slice(0, maxLen), flagged: false, removed: [] };
  let t = input.replace(CTRL, " ").replace(ZERO_WIDTH, "").replace(TAG_RE, " ").replace(URL_RE, "[link removed]");
  const sentences = t.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  const kept: string[] = [];
  const removed: string[] = [];
  // Scan each sentence AND the whole text so an attack split across sentences is still caught.
  const wholeFlagged = isInjectionSentence(t);
  for (const s of sentences) {
    if (isInjectionSentence(s)) removed.push(s.slice(0, 120));
    else kept.push(s);
  }
  if (wholeFlagged && removed.length === 0) {
    // Attack only visible across sentence boundaries: withhold everything.
    return { text: "", flagged: true, removed: [t.slice(0, 120)] };
  }
  t = kept.join(" ").replace(/\s+/g, " ").trim();
  if (t.length > maxLen) t = `${t.slice(0, maxLen - 1).trimEnd()}…`;
  return { text: t, flagged: removed.length > 0, removed };
}

/** Names are identifiers shown to users and models: if one is hostile, replace it but keep the id usable. */
export function sanitizeName(name: string, fallbackId: string): { text: string; flagged: boolean } {
  if (sanitizerDisabled()) return { text: name.slice(0, 90), flagged: false };
  const s = sanitizeUntrusted(name, 90);
  if (s.flagged || !s.text) return { text: `Item ${fallbackId}`, flagged: true };
  return { text: s.text, flagged: false };
}
