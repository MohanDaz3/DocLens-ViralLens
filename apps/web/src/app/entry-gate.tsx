"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { getAuthState, getServerAuthState, subscribeAuth } from "@/lib/auth-store";

export function EntryGate() {
  const router = useRouter();
  const auth = useSyncExternalStore(subscribeAuth, getAuthState, getServerAuthState);

  useEffect(() => {
    if (auth.status === "authenticated") router.replace("/home");
    if (auth.status === "anonymous") router.replace("/login");
  }, [auth.status, router]);

  return <div className="min-h-screen bg-ivory" />;
}
