import type { LanguageModelV2, LanguageModelV2StreamPart } from "@ai-sdk/provider";
import { planNext, type Action, type PlannerCtx, type Step } from "./planner";

/** Wraps the pure planner as a LanguageModelV2 so the normal tool loop (and the UI stream) can run it. */
export function createPlannerModel(opts: { getCtx: () => PlannerCtx; getSteps: () => Step[] }): LanguageModelV2 {
  let n = 0;
  const run = (): Action => planNext(opts.getCtx(), opts.getSteps());
  const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  return {
    specificationVersion: "v2",
    provider: "twiggy",
    modelId: "offline-planner",
    supportedUrls: {},
    async doGenerate() {
      const a = run();
      return {
        content: a.kind === "tool" ? [{ type: "tool-call" as const, toolCallId: `plan_${++n}`, toolName: a.name, input: JSON.stringify(a.args) }] : [{ type: "text" as const, text: a.text }],
        finishReason: a.kind === "tool" ? ("tool-calls" as const) : ("stop" as const),
        usage,
        warnings: [],
      };
    },
    async doStream() {
      const a = run();
      const parts: LanguageModelV2StreamPart[] = [{ type: "stream-start", warnings: [] }];
      if (a.kind === "tool") {
        parts.push({ type: "tool-call", toolCallId: `plan_${++n}`, toolName: a.name, input: JSON.stringify(a.args) });
        parts.push({ type: "finish", finishReason: "tool-calls", usage });
      } else {
        parts.push({ type: "text-start", id: "t1" }, { type: "text-delta", id: "t1", delta: a.text }, { type: "text-end", id: "t1" });
        parts.push({ type: "finish", finishReason: "stop", usage });
      }
      return { stream: new ReadableStream<LanguageModelV2StreamPart>({ start(c) { for (const p of parts) c.enqueue(p); c.close(); } }) };
    },
  };
}
