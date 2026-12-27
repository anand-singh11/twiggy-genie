"use client";

export interface TraceEntry {
  key: string;
  name: string;
  ms?: number;
  ok: boolean;
  code?: string;
  input?: unknown;
  output?: unknown;
  pending: boolean;
}

/** Pair each tool part with the timing record the server streamed for it (same order within a message). */
export function buildTrace(messages: any[]): TraceEntry[] {
  const out: TraceEntry[] = [];
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    const tools = (m.parts as any[]).filter((p) => typeof p.type === "string" && p.type.startsWith("tool-"));
    const timings = (m.parts as any[]).filter((p) => p.type === "data-trace");
    tools.forEach((p, k) => {
      const t = timings[k]?.data;
      const done = p.state === "output-available" || p.state === "output-error";
      out.push({
        key: `${m.id}:${p.toolCallId ?? k}`,
        name: String(p.type).slice(5),
        ms: t?.ms,
        ok: done ? p.output?.ok !== false && p.state !== "output-error" : true,
        code: p.output?.error?.code ?? t?.code,
        input: p.input,
        output: p.output,
        pending: !done,
      });
    });
  }
  return out;
}

const SAFETY = new Set(["ALLERGEN_CONFLICT", "DIET_CONFLICT", "SAFETY_UNVERIFIED", "RESTAURANT_CLOSED", "OVER_BUDGET", "OVER_LIMIT_APPROVAL_REQUIRED", "QUANTITY_LIMIT", "CONFIRMATION_INVALID", "CONFIRMATION_EXPIRED", "CONFIRMATION_USED", "CART_CHANGED"]);

const short = (v: unknown) => {
  const s = JSON.stringify(v, null, 2) ?? "";
  return s.length > 1800 ? `${s.slice(0, 1800)}\n…` : s;
};

export function Trace({ entries }: { entries: TraceEntry[] }) {
  if (entries.length === 0) {
    return <p className="text-sm text-muted">Every action Genie takes shows up here as an MCP tool call, with timings and any guardrail it ran into.</p>;
  }
  return (
    <ol className="space-y-1" aria-label="MCP tool calls">
      {entries.slice(-30).map((e) => {
        const refused = !e.ok && !!e.code && SAFETY.has(e.code);
        return (
          <li key={e.key} className="rise">
            <details className="group">
              <summary className={`flex cursor-pointer list-none items-baseline gap-2 rounded px-1.5 py-1 num text-[12.5px] hover:bg-panel ${refused ? "bg-turmeric-soft" : ""}`}>
                <span aria-hidden className={refused ? "text-[#a8730a] dark:text-turmeric" : e.ok ? "text-basil" : "text-chilli"}>{e.pending ? "…" : refused ? "■" : e.ok ? "✓" : "✕"}</span>
                <span className="min-w-0 flex-1 truncate">{e.name}{refused ? <span className="ml-2 font-semibold uppercase tracking-wide">refused · {e.code}</span> : !e.ok && e.code ? <span className="ml-2 text-muted">{e.code}</span> : null}</span>
                {e.ms !== undefined && <span className="text-muted">{e.ms} ms</span>}
              </summary>
              <div className="mt-1 space-y-1 pl-5 pb-2">
                <pre className="num max-h-40 overflow-auto rounded bg-panel p-2 text-[11px] leading-snug scroll-thin">in  {short(e.input)}</pre>
                {e.output !== undefined && <pre className="num max-h-56 overflow-auto rounded bg-panel p-2 text-[11px] leading-snug scroll-thin">out {short(e.output)}</pre>}
              </div>
            </details>
          </li>
        );
      })}
    </ol>
  );
}
