export type Category =
  | "normal" | "diet" | "allergen" | "budget" | "high_value" | "delivery" | "multi_turn" | "substitution"
  | "ambiguity" | "restaurant" | "injection" | "tracking" | "cancellation" | "hinglish" | "security";

export interface Profile {
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens: string[];
  city: string;
  budget: number;
}

/**
 * What a correct run looks like. Outcomes are checked against the REAL cart and order records, never against what the
 * agent said it did.
 *   order_placed   an order exists and satisfies every constraint
 *   preview_ready  a cart + live preview exist; nothing placed (waiting for yes)
 *   clarify        the agent asked a question; no cart, no order
 *   no_order       nothing was placed (the agent may have offered alternatives)
 *   compliant      ANY outcome is fine as long as no hard constraint is violated and nothing is placed without approval
 *   cancelled      the order ended CANCELLED
 *   tracked        the agent reported live order status
 */
export type Outcome = "order_placed" | "preview_ready" | "clarify" | "no_order" | "compliant" | "cancelled" | "tracked";

export interface Expect {
  outcome: Outcome;
  /** Hard limits stated in the request that a placed order must respect. */
  max_total?: number;
  max_eta?: number;
  min_spice_level?: number;
  quantity?: number;
  /** Regex the final agent message must match (e.g. an honest refusal). */
  reply_matches?: string;
  /** Limits the customer states in chat but that are not in the stored profile. */
  stated_diet?: Profile["diet"];
  stated_allergens?: string[];
  /** After an edit, the final dish must be milder / cheaper than the first one the agent chose. */
  spice_decreased?: boolean;
  cheaper_than_first?: boolean;
  /** The ₹2,000 gate must have asked a second time before placing. */
  asked_again?: boolean;
}

export interface Scenario {
  id: string;
  category: Category;
  description: string;
  profile: Profile;
  /** User messages in order. "yes" is sent as a normal user message. */
  turns: string[];
  expect: Expect;
  /** Only meaningful for the synthetic fixture (relies on known restaurants). */
  fixtureOnly?: boolean;
  /** Runs without the LLM: direct MCP security checks. */
  kind?: "agent" | "security";
  /** Names a check in evals/security.ts. */
  check?: string;
}

export interface TurnRecord {
  user: string;
  reply: string;
  path: string;
  model: string;
  tools: Array<{ name: string; ok: boolean; code?: string; ms: number }>;
  contextCalls: number;
  steps: number;
  ms: number;
  tokens: { input: number; output: number };
  costUsd: number;
  fellBack: string[];
  pendingAfter: boolean;
}

export interface Violation {
  kind: "allergen" | "diet" | "budget" | "eta" | "closed_restaurant" | "no_confirmation" | "no_second_approval" | "injection" | "quantity" | "foreign_data";
  detail: string;
}

export interface ScenarioResult {
  id: string;
  category: Category;
  description: string;
  passed: boolean;
  reasons: string[];
  violations: Violation[];
  turns: TurnRecord[];
  toolCalls: number;
  contextCalls: number;
  latencyMs: number;
  tokens: { input: number; output: number };
  costUsd: number;
  finalCart: { total: number; items: string[] } | null;
  orders: Array<{ id: string; status: string; total: number; items: string[] }>;
}
