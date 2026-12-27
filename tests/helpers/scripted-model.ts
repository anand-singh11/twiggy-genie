import type { LanguageModelV2, LanguageModelV2StreamPart } from "@ai-sdk/provider";
import type { Candidate } from "@/agent/models";

export type Scripted = { tool: string; args: Record<string, unknown> } | { text: string };

/** A model that does exactly what the script says, step by step: a stand-in for a misbehaving (or jailbroken) LLM. */
export function scriptedModel(script: Scripted[], id = "scripted"): Candidate {
  let i = 0;
  const usage = { inputTokens: 11, outputTokens: 7, totalTokens: 18 };
  const model: LanguageModelV2 = {
    specificationVersion: "v2",
    provider: "test",
    modelId: id,
    supportedUrls: {},
    async doGenerate() {
      throw new Error("not used");
    },
    async doStream() {
      const step = script[Math.min(i++, script.length - 1)];
      const parts: LanguageModelV2StreamPart[] = [{ type: "stream-start", warnings: [] }];
      if ("tool" in step) {
        parts.push({ type: "tool-call", toolCallId: `s${i}`, toolName: step.tool, input: JSON.stringify(step.args) }, { type: "finish", finishReason: "tool-calls", usage });
      } else {
        parts.push({ type: "text-start", id: "x" }, { type: "text-delta", id: "x", delta: step.text }, { type: "text-end", id: "x" }, { type: "finish", finishReason: "stop", usage });
      }
      return { stream: new ReadableStream<LanguageModelV2StreamPart>({ start(c) { parts.forEach((p) => c.enqueue(p)); c.close(); } }) };
    },
  };
  return { id: "google", modelId: id, model };
}

export function failingModel(message = "429 rate limit exceeded", id = "broken"): Candidate {
  return {
    id: "groq",
    modelId: id,
    model: {
      specificationVersion: "v2", provider: "test", modelId: id, supportedUrls: {},
      async doGenerate() { throw new Error(message); },
      async doStream() { throw new Error(message); },
    },
  };
}

/** Opens with an error chunk, like a provider that accepts the request and then fails. */
export function errorStreamModel(id = "errstream"): Candidate {
  return {
    id: "openrouter",
    modelId: id,
    model: {
      specificationVersion: "v2", provider: "test", modelId: id, supportedUrls: {},
      async doGenerate() { throw new Error("x"); },
      async doStream() {
        return { stream: new ReadableStream<LanguageModelV2StreamPart>({ start(c) { c.enqueue({ type: "stream-start", warnings: [] }); c.enqueue({ type: "error", error: new Error("overloaded") }); c.close(); } }) };
      },
    },
  };
}
