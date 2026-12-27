import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModelV2, LanguageModelV2StreamPart } from "@ai-sdk/provider";
import { log } from "../server/log";

export interface Candidate {
  id: "google" | "groq" | "openrouter" | "planner";
  modelId: string;
  model: LanguageModelV2;
}

/** Providers with a configured key, in GENIE_PROVIDER_ORDER. Model ids are env-configurable because free-tier model names change often. */
export function llmCandidates(env: NodeJS.ProcessEnv = process.env): Candidate[] {
  const order = (env.GENIE_PROVIDER_ORDER ?? "google,groq,openrouter").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const out: Candidate[] = [];
  for (const id of order) {
    if (id === "google" && env.GOOGLE_GENERATIVE_AI_API_KEY) {
      const modelId = env.GENIE_MODEL_GOOGLE || "gemini-flash-latest";
      out.push({ id, modelId, model: createGoogleGenerativeAI({ apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY })(modelId) });
    } else if (id === "groq" && env.GROQ_API_KEY) {
      const modelId = env.GENIE_MODEL_GROQ || "openai/gpt-oss-120b";
      out.push({ id, modelId, model: createGroq({ apiKey: env.GROQ_API_KEY })(modelId) });
    } else if (id === "openrouter" && env.OPENROUTER_API_KEY) {
      const modelId = env.GENIE_MODEL_OPENROUTER || "meta-llama/llama-3.3-70b-instruct:free";
      out.push({
        id, modelId,
        model: createOpenAICompatible({ name: "openrouter", baseURL: "https://openrouter.ai/api/v1", apiKey: env.OPENROUTER_API_KEY, headers: { "X-Title": "Twiggy Genie" } }).chatModel(modelId),
      });
    }
  }
  return out;
}

export interface FallbackHooks {
  onSelect?: (c: Candidate) => void;
  onFail?: (c: Candidate, err: unknown) => void;
}

const isMeta = (p: LanguageModelV2StreamPart) => p.type === "stream-start" || p.type === "response-metadata";

/**
 * A model that tries each candidate in order. A candidate is abandoned if the call throws (rate limit, 5xx,
 * malformed tool call rejected by the provider) or if its stream opens with an error, i.e. BEFORE anything was
 * shown to the user. The last candidate is the deterministic offline planner, so Genie never goes down.
 */
export function createFallbackModel(cands: Candidate[], hooks: FallbackHooks = {}): LanguageModelV2 {
  // A candidate that failed is skipped for the rest of this turn (one model instance == one turn), so a rate-limited
  // provider costs one failed call, not one per agent step. The last candidate (the planner) is never skipped.
  const dead = new Set<Candidate>();
  const live = () => {
    const alive = cands.filter((c) => !dead.has(c));
    return alive.length ? alive : cands.slice(-1);
  };
  const fail = (c: Candidate, err: unknown) => {
    if (c !== cands[cands.length - 1]) dead.add(c);
    hooks.onFail?.(c, err);
    log("warn", "llm candidate failed", { provider: c.id, model: c.modelId, error: err instanceof Error ? err.message.slice(0, 200) : String(err) });
  };
  return {
    specificationVersion: "v2",
    provider: "genie-router",
    modelId: cands.map((c) => c.id).join(">"),
    supportedUrls: {},
    async doGenerate(options) {
      let last: unknown;
      for (const c of live()) {
        try {
          const res = await c.model.doGenerate(options);
          hooks.onSelect?.(c);
          return res;
        } catch (err) {
          last = err;
          fail(c, err);
        }
      }
      throw last;
    },
    async doStream(options) {
      let last: unknown;
      for (const c of live()) {
        try {
          const res = await c.model.doStream(options);
          const reader = res.stream.getReader();
          const buffered: LanguageModelV2StreamPart[] = [];
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffered.push(value);
            if (value.type === "error") throw value.error instanceof Error ? value.error : new Error(String((value as { error: unknown }).error));
            if (!isMeta(value)) break;
          }
          hooks.onSelect?.(c);
          const stream = new ReadableStream<LanguageModelV2StreamPart>({
            start(ctrl) {
              for (const b of buffered) ctrl.enqueue(b);
            },
            async pull(ctrl) {
              const { done, value } = await reader.read();
              if (done) ctrl.close();
              else ctrl.enqueue(value);
            },
            cancel: (reason) => reader.cancel(reason),
          });
          return { ...res, stream };
        } catch (err) {
          last = err;
          fail(c, err);
        }
      }
      throw last;
    },
  };
}
