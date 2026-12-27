"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/components/hooks";

export default function Login() {
  const router = useRouter();
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [f, setF] = useState({ name: "", email: "", password: "", diet: "veg", allergens: "", city: "Bengaluru", address: "", budget: "500" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      if (mode === "login") await api("/api/auth/login", { method: "POST", body: JSON.stringify({ email: f.email, password: f.password }) });
      else await api("/api/auth/signup", { method: "POST", body: JSON.stringify({ ...f, budget: Number(f.budget) || 500 }) });
      router.replace("/");
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const input = "mt-1 w-full rounded-md border border-line bg-raised px-3 py-2.5 text-[15px]";
  return (
    <main className="grid min-h-dvh lg:grid-cols-[1.05fr_1fr]">
      <section className="relative hidden overflow-hidden bg-ink p-12 text-bg lg:flex lg:flex-col lg:justify-between" aria-hidden="false">
        <p className="font-display text-2xl font-extrabold"><span className="text-chilli">Twiggy</span> Genie</p>
        <div>
          <h1 className="font-display text-6xl font-extrabold leading-[0.98] tracking-tight">Order by<br />talking.<br /><span className="text-turmeric">Safely.</span></h1>
          <ul className="mt-8 max-w-md space-y-3 text-[15px] opacity-90">
            <li><strong>Your diet and allergies are enforced by the server,</strong> not by an AI's good intentions.</li>
            <li><strong>Nothing is ordered without your yes.</strong> Above ₹2,000, Genie asks twice.</li>
            <li><strong>Works everywhere:</strong> the same account runs in Genie and in any MCP client such as Claude or Cursor.</li>
          </ul>
        </div>
        <div className="ticket w-72 -rotate-2 self-end" style={{ ["--ticket" as string]: "#fbfcfc", ["--ticket-ink" as string]: "#14181b" }}>
          <p className="font-display text-lg font-bold">Spice House</p>
          <hr className="ticket-rule" />
          <p className="num flex justify-between text-sm"><span>2× Paneer Tikka</span><span>₹520</span></p>
          <hr className="ticket-rule" />
          <p className="flex items-baseline justify-between"><span className="stamp text-chilli">awaiting yes</span><span className="num text-xl font-bold">₹520</span></p>
        </div>
      </section>
      <section className="grid place-items-center p-6">
        <form onSubmit={submit} className="w-full max-w-sm space-y-3" aria-label={mode === "login" ? "Log in" : "Create account"}>
          <p className="font-display text-2xl font-extrabold lg:hidden"><span className="text-chilli">Twiggy</span> Genie</p>
          <h2 className="font-display text-3xl font-bold">{mode === "login" ? "Welcome back" : "Create your account"}</h2>
          {mode === "signup" && <label className="block text-sm font-medium">Name<input value={f.name} onChange={set("name")} autoComplete="name" className={input} /></label>}
          <label className="block text-sm font-medium">Email<input type="email" required value={f.email} onChange={set("email")} autoComplete="email" className={input} /></label>
          <label className="block text-sm font-medium">Password<input type="password" required minLength={8} value={f.password} onChange={set("password")} autoComplete={mode === "login" ? "current-password" : "new-password"} className={input} /></label>
          {mode === "signup" && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-sm font-medium">Diet
                  <select value={f.diet} onChange={set("diet")} className={input}><option value="veg">Vegetarian</option><option value="jain">Jain</option><option value="eggetarian">Eggetarian</option><option value="nonveg">Non-vegetarian</option></select>
                </label>
                <label className="block text-sm font-medium">Budget (₹)<input inputMode="numeric" value={f.budget} onChange={set("budget")} className={input} /></label>
              </div>
              <label className="block text-sm font-medium">Allergens <span className="font-normal text-muted">(comma separated)</span><input value={f.allergens} onChange={set("allergens")} placeholder="peanuts, milk" className={input} /></label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-sm font-medium">City<input value={f.city} onChange={set("city")} className={input} /></label>
                <label className="block text-sm font-medium">Address<input value={f.address} onChange={set("address")} className={input} /></label>
              </div>
            </>
          )}
          {err && <p role="alert" className="border-l-4 border-chilli bg-panel px-3 py-2 text-sm">{err}</p>}
          <button disabled={busy} className="w-full rounded-md bg-chilli py-3 font-semibold text-chilli-ink transition hover:brightness-95 disabled:opacity-60">{busy ? "One moment…" : mode === "login" ? "Log in" : "Create account"}</button>
          <p className="text-center text-sm text-muted">
            {mode === "login" ? "New here? " : "Already have an account? "}
            <button type="button" onClick={() => { setMode(mode === "login" ? "signup" : "login"); setErr(""); }} className="font-semibold text-chilli underline-offset-2 hover:underline">{mode === "login" ? "Create an account" : "Log in"}</button>
          </p>
        </form>
      </section>
    </main>
  );
}
