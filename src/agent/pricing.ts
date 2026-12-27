/**
 * Indicative LIST prices (USD per 1M tokens) used only to report an estimated cost in eval results.
 * Free-tier usage actually costs $0; these numbers answer "what would this run cost at list price?".
 * They are approximations that drift: override with LLM_PRICE_IN_PER_M / LLM_PRICE_OUT_PER_M, and always
 * read the cost line in a report together with the model id it names.
 */
const TABLE: Array<{ match: RegExp; in: number; out: number; note: string }> = [
  { match: /flash-lite/i, in: 0.1, out: 0.4, note: "Gemini Flash-Lite class" },
  { match: /gemini.*flash/i, in: 0.3, out: 2.5, note: "Gemini Flash class" },
  { match: /gpt-oss-120b/i, in: 0.15, out: 0.75, note: "gpt-oss-120b class" },
  { match: /llama-3\.3-70b/i, in: 0.59, out: 0.79, note: "Llama 3.3 70B class" },
  { match: /:free$/i, in: 0, out: 0, note: "OpenRouter free tier" },
];

export function priceFor(modelId: string): { in: number; out: number; note: string } {
  const envIn = Number(process.env.LLM_PRICE_IN_PER_M);
  const envOut = Number(process.env.LLM_PRICE_OUT_PER_M);
  if (Number.isFinite(envIn) && Number.isFinite(envOut) && process.env.LLM_PRICE_IN_PER_M) return { in: envIn, out: envOut, note: "from LLM_PRICE_* env" };
  return TABLE.find((r) => r.match.test(modelId)) ?? { in: 0, out: 0, note: "unknown model: cost not estimated" };
}

export function estimateCostUsd(modelId: string, inputTokens: number, outputTokens: number): number {
  const p = priceFor(modelId);
  return (inputTokens * p.in + outputTokens * p.out) / 1_000_000;
}
