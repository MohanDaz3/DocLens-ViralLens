"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { DocumentLibrary } from "@/components/library/DocumentLibrary";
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
    <div className="flex min-h-screen flex-col bg-background">
      <header className="border-b border-foreground/10">
        <div className="mx-auto flex h-16 w-full max-w-5xl items-center justify-between px-6">
          <p className="text-sm font-semibold tracking-tight">DocsLens</p>
          <div className="flex items-center gap-4">
            <p className="text-sm text-muted">{user.name}</p>
            <button
              type="button"
              onClick={() => {
                void signOut().then(() => router.replace("/login"));
              }}
              className="text-sm font-medium text-accent"
            >
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-16">
        <p className="text-xs font-medium tracking-wide text-muted uppercase">Library</p>
        <h1 className="font-display mt-4 max-w-2xl text-4xl tracking-tight text-balance sm:text-5xl">
          Welcome back.
        </h1>
        <p className="mt-4 max-w-xl text-lg leading-8 text-muted">
          {user.name}, your PDFs stay with this account.
        </p>
        <DocumentLibrary />
      </main>
    </div>
  );
}
