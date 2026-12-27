"use client";
import { useState } from "react";
import { api, type Me } from "./hooks";

export function ProfileDialog({ me, onClose, onSaved }: { me: Me; onClose: () => void; onSaved: () => void }) {
  const p = me.profile;
  const [diet, setDiet] = useState(p.diet);
  const [allergens, setAllergens] = useState(p.allergens.join(", "));
  const [city, setCity] = useState(p.city ?? "");
  const [address, setAddress] = useState(p.address ?? "");
  const [budget, setBudget] = useState(String(p.defaultBudget));
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      await api("/api/profile", { method: "PUT", body: JSON.stringify({ diet, allergens, city, address, budget: Number(budget) }) });
      onSaved();
      onClose();
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const field = "mt-1 w-full rounded-md border border-line bg-raised px-3 py-2 text-sm";
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label="Edit profile">
      <form onSubmit={save} className="w-full max-w-md space-y-3 rounded-xl border border-line bg-panel p-5 shadow-xl">
        <h2 className="font-display text-xl font-bold">Your profile</h2>
        <p className="text-sm text-muted">Genie and the server both apply this to every search and cart change.</p>
        <label className="block text-sm font-medium">Diet
          <select value={diet} onChange={(e) => setDiet(e.target.value)} className={field}>
            <option value="veg">Vegetarian</option><option value="jain">Jain</option><option value="eggetarian">Eggetarian</option><option value="nonveg">Non-vegetarian</option>
          </select>
        </label>
        <label className="block text-sm font-medium">Allergens <span className="font-normal text-muted">(comma separated)</span>
          <input value={allergens} onChange={(e) => setAllergens(e.target.value)} placeholder="peanuts, milk" className={field} />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-sm font-medium">City<input value={city} onChange={(e) => setCity(e.target.value)} className={field} /></label>
          <label className="block text-sm font-medium">Default budget (₹)<input inputMode="numeric" value={budget} onChange={(e) => setBudget(e.target.value)} className={field} /></label>
        </div>
        <label className="block text-sm font-medium">Delivery address<input value={address} onChange={(e) => setAddress(e.target.value)} className={field} /></label>
        {err && <p role="alert" className="text-sm text-chilli">{err}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="rounded-md border border-line px-4 py-2 text-sm hover:bg-raised">Cancel</button>
          <button disabled={busy} className="rounded-md bg-chilli px-4 py-2 text-sm font-semibold text-chilli-ink disabled:opacity-50">Save</button>
        </div>
      </form>
    </div>
  );
}
