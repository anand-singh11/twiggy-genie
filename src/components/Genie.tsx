"use client";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GenieUIMessage } from "@/agent/genie";
import { PendingLine, ToolPartView } from "./Cards";
import { Rich, inr } from "./format";
import { api, useCart, useGuardrailLog, type Me } from "./hooks";
import { OrderTracker } from "./OrderTracker";
import { ProfileDialog } from "./ProfileDialog";
import { Ticket } from "./Ticket";
import { buildTrace, Trace } from "./Trace";
import { speak, useVoice } from "./voice";

const STORAGE = (uid: string) => `twiggy-genie:v1:${uid}`;
const newChatId = () => `c${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;

function readSaved(uid: string): { chatId: string; messages: GenieUIMessage[] } | null {
  try {
    const raw = localStorage.getItem(STORAGE(uid));
    if (!raw) return null;
    const s = JSON.parse(raw) as { chatId: string; messages: GenieUIMessage[] };
    // drop anything that was mid-flight when the page closed
    const ok = (s.messages ?? []).filter((m) => (m.parts as any[]).every((p) => !String(p.type).startsWith("tool-") || p.state === "output-available" || p.state === "output-error"));
    return { chatId: s.chatId, messages: ok };
  } catch {
    return null;
  }
}

export default function Genie({ me, reloadMe }: { me: Me; reloadMe: () => void }) {
  const [chat, setChat] = useState<{ chatId: string; messages: GenieUIMessage[] } | null>(null);
  useEffect(() => {
    setChat(readSaved(me.user.id) ?? { chatId: newChatId(), messages: [] });
  }, [me.user.id]);
  if (!chat) return <div className="grid h-dvh place-items-center text-muted">Warming up the kitchen…</div>;
  return (
    <ChatShell
      key={chat.chatId}
      me={me}
      reloadMe={reloadMe}
      chatId={chat.chatId}
      initial={chat.messages}
      onNewChat={() => {
        localStorage.removeItem(STORAGE(me.user.id));
        setChat({ chatId: newChatId(), messages: [] });
      }}
    />
  );
}

const STARTERS = ["Something spicy and vegetarian under ₹300", "Biryani for dinner", "Surprise me", "My usual", "Mujhe teekha veg khana chahiye"];

function ChatShell({ me, reloadMe, chatId, initial, onNewChat }: { me: Me; reloadMe: () => void; chatId: string; initial: GenieUIMessage[]; onNewChat: () => void }) {
  const router = useRouter();
  const transport = useMemo(() => new DefaultChatTransport({ api: "/api/chat" }), []);
  const { messages, sendMessage, setMessages, status, error, stop } = useChat<GenieUIMessage>({ id: chatId, transport, messages: initial });
  const busy = status === "submitted" || status === "streaming";
  const { cart, refresh } = useCart();
  const [draft, setDraft] = useState("");
  const [tab, setTab] = useState<"chat" | "ticket" | "trace">("chat");
  const [profileOpen, setProfileOpen] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(false);
  const [lang, setLang] = useState("en-IN");
  const bottom = useRef<HTMLDivElement>(null);
  const [activeOrder, setActiveOrder] = useState<string | null>(null);
  const guardrailLog = useGuardrailLog(messages.length);

  const send = useCallback((text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    setDraft("");
    setTab("chat");
    void sendMessage({ text: t });
  }, [busy, sendMessage]);

  const voice = useVoice({ lang, onInterim: setDraft, onFinal: (t) => send(t) });

  // persist the transcript and keep the ticket in step with the server
  useEffect(() => {
    if (status !== "ready") return;
    refresh();
    try {
      localStorage.setItem(STORAGE(me.user.id), JSON.stringify({ chatId, messages: messages.slice(-60) }));
    } catch {
      /* storage full or unavailable: the chat still works */
    }
  }, [status, messages, chatId, me.user.id, refresh]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, status]);

  // resume tracking of an in-flight order after a reload
  useEffect(() => {
    api<{ orders: Array<{ order_id: string; status: string }> }>("/api/orders?limit=1")
      .then((r) => {
        const o = r.orders[0];
        if (o && !["DELIVERED", "CANCELLED"].includes(o.status)) setActiveOrder(o.order_id);
      })
      .catch(() => undefined);
  }, []);

  const parts = useMemo(() => messages.flatMap((m) => (m.parts as any[]).map((p) => ({ m, p }))), [messages]);
  const latestPreview = useMemo(() => [...parts].reverse().find((x) => x.p.type === "tool-preview_order" && x.p.state === "output-available" && x.p.output?.ok), [parts]);
  const lastPlacedIdx = parts.findLastIndex((x) => x.p.type === "tool-place_order" && x.p.output?.ok);
  const previewIdx = latestPreview ? parts.indexOf(latestPreview) : -1;
  const awaiting = !!latestPreview && previewIdx > lastPlacedIdx && (cart?.items.length ?? 0) > 0;
  const flagged = awaiting && !!latestPreview?.p.output?.requires_over_limit_approval;

  useEffect(() => {
    const placed = parts.findLast((x) => x.p.type === "tool-place_order" && x.p.output?.ok);
    if (placed) setActiveOrder(placed.p.output.order_id);
  }, [parts]);

  const trace = useMemo(() => buildTrace(messages), [messages]);
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const suggestions: string[] = ((lastAssistant?.parts as any[] | undefined)?.find((p) => p.type === "data-suggestions")?.data as string[] | undefined) ?? [];

  const lastSpoken = useRef<string>("");
  useEffect(() => {
    if (!speakReplies || status !== "ready" || !lastAssistant) return;
    const text = (lastAssistant.parts as any[]).filter((p) => p.type === "text").map((p) => p.text).join(" ");
    if (text && lastSpoken.current !== lastAssistant.id + text.length) {
      lastSpoken.current = lastAssistant.id + text.length;
      speak(text, lang);
    }
  }, [status, speakReplies, lastAssistant, lang]);

  const onOrderStatus = useCallback((s: string, order: any) => {
    const label: Record<string, string> = { ACCEPTED: "The restaurant accepted your order.", PREPARING: "The kitchen is preparing your food.", OUT_FOR_DELIVERY: "Your order is out for delivery.", DELIVERED: "Your order was delivered. Enjoy!", CANCELLED: "Your order was cancelled." };
    if (!label[s]) return;
    setMessages((prev) => [...prev, { id: `note-${order.order_id}-${s}`, role: "assistant", parts: [{ type: "text", text: `Update on **${order.order_id}**: ${label[s]}` }] } as GenieUIMessage]);
    if (["DELIVERED", "CANCELLED"].includes(s)) setActiveOrder(null);
    refresh();
  }, [setMessages, refresh]);

  async function signOut() {
    await api("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    localStorage.removeItem(STORAGE(me.user.id));
    router.replace("/login");
  }

  const p = me.profile;
  const dietLabel: Record<string, string> = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-veg" };
  const showWelcome = messages.length === 0;

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex items-center gap-3 border-b border-line bg-panel px-4 py-2.5">
        <p className="font-display text-xl font-extrabold tracking-tight"><span className="text-chilli">Twiggy</span> Genie</p>
        <ul className="ml-2 hidden flex-wrap gap-1.5 md:flex" aria-label="Active guardrails">
          <li className="num rounded-full border border-line px-2.5 py-0.5 text-[11px]">{dietLabel[p.diet] ?? p.diet}</li>
          {p.allergens.map((a) => <li key={a} className="num rounded-full border border-turmeric bg-turmeric-soft px-2.5 py-0.5 text-[11px]">no {a}</li>)}
          <li className="num rounded-full border border-line px-2.5 py-0.5 text-[11px]">{inr(p.defaultBudget)} budget</li>
          <li className="num rounded-full border border-line px-2.5 py-0.5 text-[11px]">confirm above ₹2,000</li>
        </ul>
        <nav className="ml-auto flex items-center gap-1 text-sm">
          <button onClick={() => setProfileOpen(true)} className="rounded-md px-2.5 py-1.5 hover:bg-raised">Profile</button>
          <Link href="/orders" className="rounded-md px-2.5 py-1.5 hover:bg-raised">Orders</Link>
          <Link href="/connect" className="rounded-md px-2.5 py-1.5 hover:bg-raised">Connect MCP</Link>
          <button onClick={onNewChat} className="rounded-md px-2.5 py-1.5 hover:bg-raised">New chat</button>
          <button onClick={signOut} className="rounded-md px-2.5 py-1.5 text-muted hover:bg-raised">Sign out</button>
        </nav>
      </header>

      <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_380px]">
        {/* ───────── conversation ───────── */}
        <section className={`${tab === "chat" ? "flex" : "hidden"} min-h-0 flex-col lg:flex`} aria-label="Conversation">
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-8">
            <div className="mx-auto max-w-2xl space-y-4">
              {showWelcome && (
                <div className="rise pt-6">
                  <h1 className="font-display text-4xl font-extrabold leading-[1.05] tracking-tight sm:text-5xl">What are you<br />craving{me.user.displayName ? `, ${me.user.displayName.split(" ")[0]}` : ""}?</h1>
                  <p className="mt-3 max-w-lg text-muted">Tell me in your own words (English, Hindi or Hinglish). I search, build your cart and show a preview, and nothing is ordered until you say yes. Your diet and allergies are enforced by the server, not just by me.</p>
                  <div className="mt-5 flex flex-wrap gap-2">
                    {STARTERS.map((s) => <button key={s} onClick={() => send(s)} className="rounded-full border border-line bg-raised px-3.5 py-1.5 text-sm hover:border-chilli hover:text-chilli">{s}</button>)}
                  </div>
                </div>
              )}
              {messages.map((m) =>
                m.role === "user" ? (
                  <div key={m.id} className="rise flex justify-end">
                    <p className="max-w-[85%] rounded-2xl rounded-br-sm bg-ink px-4 py-2.5 text-bg">{(m.parts as any[]).filter((x) => x.type === "text").map((x) => x.text).join(" ")}</p>
                  </div>
                ) : (
                  <div key={m.id} className="rise border-l-2 border-chilli/70 pl-3.5">
                    <p className="num mb-1 text-[10.5px] font-semibold uppercase tracking-[0.2em] text-muted">Genie</p>
                    {(m.parts as any[]).map((part, i) =>
                      part.type === "text" ? <Rich key={i} text={part.text} /> : String(part.type).startsWith("tool-") ? <ToolPartView key={part.toolCallId ?? i} part={part} latestPreviewId={latestPreview?.p.toolCallId ?? null} busy={busy} onSend={send} /> : null,
                    )}
                  </div>
                ),
              )}
              {status === "submitted" && <PendingLine name="get_profile" />}
              {status === "streaming" && messages.at(-1)?.role === "assistant" && (messages.at(-1)!.parts as any[]).length === 0 && <PendingLine name="search_restaurants" />}
              {error && <p role="alert" className="rounded-md border-l-4 border-chilli bg-panel px-3 py-2 text-sm">{error.message.includes("{") ? "Something went wrong. Please try again." : error.message}</p>}
              {!busy && suggestions.length > 0 && (
                <div className="flex flex-wrap gap-2 pl-4">{suggestions.map((s) => <button key={s} onClick={() => send(s)} className="rounded-full border border-line bg-raised px-3 py-1 text-sm hover:border-chilli">{s}</button>)}</div>
              )}
              <div ref={bottom} />
            </div>
          </div>

          <form onSubmit={(e) => { e.preventDefault(); send(draft); }} className="border-t border-line bg-panel px-4 py-3 sm:px-8">
            <div className="mx-auto flex max-w-2xl items-end gap-2">
              <textarea
                id="genie-input" rows={1} value={draft} onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(draft); } }}
                placeholder={voice.listening ? "Listening…" : "Order something, or ask Genie to change your cart"}
                aria-label="Message Genie" maxLength={1000}
                className="max-h-32 min-h-11 flex-1 resize-none rounded-xl border border-line bg-raised px-3.5 py-2.5 text-[15px] placeholder:text-muted"
              />
              {voice.supported && (
                <button type="button" onClick={voice.toggle} aria-pressed={voice.listening} aria-label="Speak your order" className={`h-11 w-11 rounded-xl border border-line text-lg ${voice.listening ? "bg-chilli text-chilli-ink" : "bg-raised hover:border-chilli"}`}>{voice.listening ? "■" : "🎤"}</button>
              )}
              {busy ? (
                <button type="button" onClick={() => stop()} className="h-11 rounded-xl border border-line bg-raised px-4 text-sm font-semibold">Stop</button>
              ) : (
                <button disabled={!draft.trim()} className="h-11 rounded-xl bg-chilli px-5 text-sm font-semibold text-chilli-ink transition hover:brightness-95 disabled:opacity-40">Send</button>
              )}
            </div>
            {voice.supported && (
              <div className="mx-auto mt-2 flex max-w-2xl items-center gap-4 text-xs text-muted">
                <label className="flex items-center gap-1.5"><input type="checkbox" checked={speakReplies} onChange={(e) => setSpeakReplies(e.target.checked)} /> Read replies aloud</label>
                <label className="flex items-center gap-1.5">Voice
                  <select value={lang} onChange={(e) => setLang(e.target.value)} className="rounded border border-line bg-raised px-1 py-0.5"><option value="en-IN">English</option><option value="hi-IN">हिन्दी / Hinglish</option></select>
                </label>
              </div>
            )}
          </form>
        </section>

        {/* ───────── ticket, live order, MCP trace ───────── */}
        <aside className={`${tab === "chat" ? "hidden" : "block"} scroll-thin min-h-0 overflow-y-auto border-l border-line bg-panel px-4 py-4 lg:block`} aria-label="Order ticket and tool trace">
          <div className={tab === "trace" ? "hidden lg:block" : ""}>
            <Ticket cart={cart} awaiting={awaiting} flagged={flagged} />
            {activeOrder && (
              <div className="mt-5">
                <h2 className="num mb-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-muted">Live order</h2>
                <OrderTracker orderId={activeOrder} onStatus={onOrderStatus} />
              </div>
            )}
          </div>
          <div className={`mt-6 ${tab === "ticket" ? "hidden lg:block" : ""}`}>
            <h2 className="num mb-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-muted">MCP tool trace</h2>
            <Trace entries={trace} />
            {guardrailLog.length > 0 && (
              <div className="mt-6">
                <h2 className="num mb-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-muted">Guardrail log (server)</h2>
                <ul className="space-y-1.5">
                  {guardrailLog.slice(0, 6).map((g, i) => (
                    <li key={i} className="border-l-4 border-turmeric bg-turmeric-soft px-2 py-1 text-xs"><span className="num font-bold">{g.code}</span> · {g.action}{g.reasons[0] ? <span className="block opacity-80">{g.reasons[0]}</span> : null}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </aside>
      </div>

      <nav className="grid grid-cols-3 border-t border-line bg-panel text-sm lg:hidden" aria-label="Sections">
        {([["chat", "Chat"], ["ticket", `Ticket${cart?.item_count ? ` (${cart.item_count})` : ""}`], ["trace", "Trace"]] as const).map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)} aria-current={tab === k} className={`py-3 font-medium ${tab === k ? "border-t-2 border-chilli text-chilli" : "text-muted"}`}>{label}</button>
        ))}
      </nav>
      {profileOpen && <ProfileDialog me={me} onClose={() => setProfileOpen(false)} onSaved={reloadMe} />}
    </div>
  );
}
