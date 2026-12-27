"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import Genie from "@/components/Genie";
import { api, type Me } from "@/components/hooks";

export default function Home() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const load = useCallback(async () => {
    try {
      setMe(await api<Me>("/api/auth/me"));
    } catch (e) {
      if ((e as { status?: number }).status === 401) router.replace("/login");
    }
  }, [router]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!me) return <div className="grid h-dvh place-items-center text-muted">Warming up the kitchen…</div>;
  return <Genie me={me} reloadMe={load} />;
}
