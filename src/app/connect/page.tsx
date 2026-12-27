"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/components/hooks";

const TOOLS = [
  ["get_profile", "diet, allergens, usual and recent orders"],
  ["search_restaurants", "filtered by diet, allergens, price, rating, ETA"],
  ["get_menu", "every dish flagged eligible or not, with reasons"],
  ["add_to_cart", "refuses allergens, diet breaks, closed restaurants"],
  ["remove_from_cart", "edit the cart"],
  ["view_cart", "live server-side cart"],
  ["preview_order", "total + single-use confirmation id"],
  ["place_order", "needs that confirmation id, nothing else works"],
  ["track_order", "PLACED to DELIVERED"],
  ["cancel_order", "until it is out for delivery"],
] as const;

export default function Connect() {
  const router = useRouter();
  const [origin, setOrigin] = useState("");
  const [token, setToken] = useState("");
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState("");
  useEffect(() => {
    setOrigin(window.location.origin);
    api("/api/auth/me").catch(() => router.replace("/login"));
  }, [router]);

  async function mint() {
    setErr("");
    try {
      setToken((await api<{ token: string }>("/api/auth/api-token", { method: "POST" })).token);
    } catch (e) {
      setErr((e as Error).message);
    }
  }
  const url = `${origin}/mcp`;
  const t = token || "<YOUR_TOKEN>";
  const snippets: Array<[string, string]> = [
    ["Cursor / VS Code (mcp.json)", JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${t}` } } } }, null, 2)],
    ["Claude Desktop (via mcp-remote)", JSON.stringify({ mcpServers: { twiggy: { command: "npx", args: ["-y", "mcp-remote", url, "--header", `Authorization:Bearer ${t}`] } } }, null, 2)],
    ["MCP Inspector", `npx @modelcontextprotocol/inspector\n# Transport: Streamable HTTP\n# URL: ${url}\n# Authentication > Bearer token: ${t}`],
    ["curl", `curl -s ${url} \\\n  -H "Authorization: Bearer ${t}" -H "Content-Type: application/json" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`],
  ];
  const copy = async (k: string, v: string) => {
    await navigator.clipboard.writeText(v).catch(() => undefined);
    setCopied(k);
    setTimeout(() => setCopied(""), 1500);
  };
  return (
    <main className="mx-auto max-w-3xl px-5 py-10">
      <Link href="/" className="text-sm text-muted hover:text-chilli">← Back to Genie</Link>
      <h1 className="mt-3 font-display text-4xl font-extrabold tracking-tight">Use Twiggy from any AI assistant</h1>
      <p className="mt-2 max-w-xl text-muted">Genie is just one client of a public MCP server. Connect Claude, Cursor or MCP Inspector to the same account: same cart, same orders, same guardrails.</p>

      <section className="mt-6 rounded-lg border border-line bg-panel p-4">
        <p className="num text-[11px] uppercase tracking-[0.2em] text-muted">MCP endpoint (Streamable HTTP)</p>
        <p className="num mt-1 break-all text-lg">{url}</p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button onClick={mint} className="rounded-md bg-chilli px-4 py-2 text-sm font-semibold text-chilli-ink">Generate my token</button>
          {token && <code className="num break-all rounded bg-raised px-2 py-1 text-xs">{token}</code>}
          {token && <span className="text-xs text-muted">Shown once. Valid 30 days. It acts as you.</span>}
        </div>
        {err && <p role="alert" className="mt-2 text-sm text-chilli">{err}</p>}
      </section>

      <div className="mt-6 space-y-4">
        {snippets.map(([title, body]) => (
          <section key={title}>
            <div className="flex items-center justify-between"><h2 className="font-display text-lg font-semibold">{title}</h2><button onClick={() => copy(title, body)} className="rounded border border-line px-2.5 py-1 text-xs hover:bg-panel">{copied === title ? "Copied" : "Copy"}</button></div>
            <pre className="num mt-1.5 overflow-x-auto rounded-lg bg-ink p-3 text-[12.5px] leading-relaxed text-bg scroll-thin">{body}</pre>
          </section>
        ))}
      </div>

      <h2 className="mt-8 font-display text-xl font-semibold">Tools</h2>
      <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
        {TOOLS.map(([n, d]) => <li key={n} className="flex gap-3 px-3 py-2 text-sm"><code className="num w-40 shrink-0 font-semibold">{n}</code><span className="text-muted">{d}</span></li>)}
      </ul>
    </main>
  );
}
