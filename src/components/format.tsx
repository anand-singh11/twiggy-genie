import type { ReactNode } from "react";

export const inr = (n: number | null | undefined): string => (n === null || n === undefined ? "-" : `₹${Number.isInteger(n) ? n : n.toFixed(2)}`);

function inline(s: string): ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*)/g).map((part, i) => (part.startsWith("**") && part.endsWith("**") ? <strong key={i} className="font-semibold">{part.slice(2, -2)}</strong> : part));
}

/** Tiny, safe renderer for the only markdown Genie uses: **bold**, line breaks and • bullets. No HTML is ever injected. */
export function Rich({ text }: { text: string }) {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  return (
    <div className="space-y-1.5">
      {lines.map((l, i) =>
        l.trimStart().startsWith("•") ? (
          <div key={i} className="flex gap-2 pl-1 num text-[13px]"><span aria-hidden>•</span><span>{inline(l.trimStart().slice(1).trim())}</span></div>
        ) : (
          <p key={i}>{inline(l)}</p>
        ),
      )}
    </div>
  );
}

export const plain = (text: string) => text.replace(/\*\*/g, "").replace(/•/g, "").replace(/\s+/g, " ").trim();

export const STATUS_STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export const STATUS_LABEL: Record<string, string> = {
  PLACED: "Placed", ACCEPTED: "Accepted", PREPARING: "Preparing", OUT_FOR_DELIVERY: "On the way", DELIVERED: "Delivered", CANCELLED: "Cancelled",
};
