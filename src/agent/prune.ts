import type { UIMessage } from "ai";

export function lastUserText(messages: UIMessage[]): string {
  const m = [...messages].reverse().find((x) => x.role === "user");
  return (m?.parts ?? []).map((p) => (p.type === "text" ? p.text : "")).join(" ").trim();
}

/**
 * Keep the last two user turns in full; shrink older tool results to a stub so a long chat does not carry
 * every old menu in its prompt (cart and order state are re-injected fresh each turn anyway).
 */
export function pruneHistory<T extends UIMessage>(messages: T[], keepTurns = 2): T[] {
  const recent = messages.slice(-24);
  const userIdx = recent.map((m, i) => (m.role === "user" ? i : -1)).filter((i) => i >= 0);
  const cut = userIdx.length > keepTurns ? userIdx[userIdx.length - keepTurns] : 0;
  return recent.map((m, i) => {
    if (i >= cut || m.role !== "assistant") return m;
    return {
      ...m,
      parts: m.parts
        .filter((p) => !p.type.startsWith("data-"))
        .map((p) => (p.type.startsWith("tool-") && "output" in p && p.output !== undefined ? ({ ...p, output: { ok: true, omitted: true } } as typeof p) : p)),
    } as T;
  });
}
