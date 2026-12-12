"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { DocumentWorkspace } from "@/components/library/DocumentWorkspace";
import { unauthenticatedHomeRedirect } from "@/lib/auth-policy";
import { getAuthState, getServerAuthState, signOut, subscribeAuth } from "@/lib/auth-store";

export function HomeScreen() {
  const router = useRouter();
  const auth = useSyncExternalStore(subscribeAuth, getAuthState, getServerAuthState);

  useEffect(() => {
    const target = unauthenticatedHomeRedirect(auth.status);
    if (target) router.replace(target);
  }, [auth.status, router]);

  if (auth.status !== "authenticated" || !auth.user) return null;

  const user = auth.user;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background">
      <header className="border-line flex h-14 shrink-0 items-center justify-between border-b px-5">
        <p className="font-display text-lg tracking-tight">DocsLens</p>
        <div className="flex items-center gap-4">
          <p className="text-sm text-muted">{user.name}</p>
          <button
            type="button"
            onClick={() => {
              void signOut().then(() => router.replace("/login"));
            }}
            className="text-sm font-medium text-teal"
          >
            Sign out
          </button>
        </div>
      </header>
      <main className="min-h-0 flex-1">
        <DocumentWorkspace />
      </main>
    </div>
  );
}
