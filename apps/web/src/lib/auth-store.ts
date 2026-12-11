"use client";

import { ensureAuthenticated, logoutRequest, setAccessToken } from "@/lib/api";
import { writeSession } from "@/lib/session";
import type { PublicUser } from "@/lib/user";

export type AuthStatus = "loading" | "anonymous" | "authenticated";

export type AuthState = {
  status: AuthStatus;
  user: PublicUser | null;
};

const loadingState: AuthState = { status: "loading", user: null };
let state: AuthState = loadingState;
let started = false;
const listeners = new Set<() => void>();

function emit(next: AuthState) {
  state = next;
  for (const listener of listeners) listener();
}

async function bootstrap() {
  if (started) return;
  started = true;
  const user = await ensureAuthenticated();
  emit(user ? { status: "authenticated", user } : { status: "anonymous", user: null });
}

export function subscribeAuth(listener: () => void) {
  listeners.add(listener);
  void bootstrap();
  return () => {
    listeners.delete(listener);
  };
}

export function getAuthState(): AuthState {
  return state;
}

export function getServerAuthState(): AuthState {
  return loadingState;
}

export function noteSignedIn(user: PublicUser, accessToken: string) {
  setAccessToken(accessToken);
  writeSession(user);
  started = true;
  emit({ status: "authenticated", user });
}

export async function signOut() {
  await logoutRequest();
  started = true;
  emit({ status: "anonymous", user: null });
}
