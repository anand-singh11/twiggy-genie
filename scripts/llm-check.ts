/** npm run llm:check   Probes every configured LLM provider with a tiny tool-calling task: key valid? model id valid? tools work? */
import "./_env";
import { generateText, jsonSchema, stepCountIs, tool } from "ai";
import { llmCandidates } from "../src/agent/models";

async function main() {

  const cands = llmCandidates();
  if (cands.length === 0) {
    console.log("No provider keys set. Add GOOGLE_GENERATIVE_AI_API_KEY, GROQ_API_KEY and/or OPENROUTER_API_KEY to .env.local.");
    console.log("Genie will still work: it falls back to its deterministic offline planner.");
    process.exit(0);
  }
  let failures = 0;
  for (const c of cands) {
    const t0 = performance.now();
    let called = false;
    try {
      const r = await generateText({
        model: c.model,
        prompt: "Call the ping tool with word 'twiggy', then reply with the single word done.",
        tools: { ping: tool({ description: "Echo a word", inputSchema: jsonSchema({ type: "object", properties: { word: { type: "string" } }, required: ["word"] }), execute: async ({ word }: { word: string }) => { called = true; return { echoed: word }; } }) },
        stopWhen: stepCountIs(3),
        maxRetries: 0,
      });
      const ms = Math.round(performance.now() - t0);
      console.log(`${called ? "PASS" : "WARN"}  ${c.id.padEnd(10)} ${c.modelId.padEnd(44)} ${String(ms).padStart(5)} ms  tokens in/out ${r.usage.inputTokens ?? "?"}/${r.usage.outputTokens ?? "?"}  tool called: ${called}`);
      if (!called) failures++;
    } catch (e) {
      failures++;
      console.log(`FAIL  ${c.id.padEnd(10)} ${c.modelId.padEnd(44)} ${(e as Error).message.slice(0, 140)}`);
    }
  }
  console.log(failures ? "\nFix failing providers (model id, key, quota) or reorder GENIE_PROVIDER_ORDER." : "\nAll configured providers can call tools.");
  process.exit(failures ? 1 : 0);

}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
