"use client";

import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { getAuthState, getServerAuthState, subscribeAuth } from "@/lib/auth-store";

const cards = [
  {
    title: "DocsLens library",
    text: "Your PDFs stay with this account.",
  },
  {
    title: "DocsLens pages",
    text: "Read each page in the original order.",
  },
  {
    title: "DocsLens status",
    text: "See when a document is ready to open.",
  },
];

export function AuthScreen({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const auth = useSyncExternalStore(subscribeAuth, getAuthState, getServerAuthState);

  useEffect(() => {
    if (auth.status === "authenticated") router.replace("/home");
  }, [auth.status, router]);

  if (auth.status === "authenticated") return null;

  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <section className="relative flex min-h-screen items-center bg-gradient-to-br from-[#f7fcfb] via-[#e3f4f0] to-[#c9e8e2] px-8 py-28 text-ink sm:px-12 lg:px-14">
        <div className="absolute top-10 left-8 w-fit sm:left-12 lg:left-14">
          <h1 className="font-display text-5xl tracking-tight sm:text-6xl">DocsLens</h1>
          <p className="mt-1 text-right text-sm tracking-wide text-teal">AI powered</p>
        </div>
        <div className="grid w-full grid-cols-3 gap-3">
          {cards.map((card) => (
            <article key={card.title} className="rounded-2xl border border-white/80 bg-paper px-4 py-4">
              <h2 className="text-sm font-semibold">{card.title}</h2>
              <p className="mt-1 text-sm leading-6 text-muted">{card.text}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="flex items-center bg-paper px-6 py-12 text-ink sm:px-12">
        <div className="mx-auto w-full max-w-sm">
          <h2 className="font-display text-4xl tracking-tight">{title}</h2>
          <div className="mt-8">{children}</div>
        </div>
      </section>
    </div>
  );
}
