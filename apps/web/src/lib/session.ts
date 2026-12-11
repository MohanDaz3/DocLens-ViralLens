import type { PublicUser } from "@/lib/user";

const storageKey = "doculens.session";

let snapshotRaw: string | null | undefined;
let snapshotUser: PublicUser | null = null;

function parseUser(raw: string): PublicUser | null {
  try {
    const parsed = JSON.parse(raw) as Partial<PublicUser>;
    if (!parsed.id || !parsed.name || !parsed.email) return null;
    return parsed as PublicUser;
  } catch {
    return null;
  }
}

export function readSession(): PublicUser | null {
  if (typeof window === "undefined") return null;

  const raw = sessionStorage.getItem(storageKey);
  if (raw === snapshotRaw) return snapshotUser;

  snapshotRaw = raw;
  snapshotUser = raw ? parseUser(raw) : null;
  return snapshotUser;
}

export function writeSession(user: PublicUser) {
  const stored: PublicUser = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
    emailVerified: user.emailVerified,
  };
  const raw = JSON.stringify(stored);
  sessionStorage.setItem(storageKey, raw);
  snapshotRaw = raw;
  snapshotUser = stored;
}

export function clearSession() {
  sessionStorage.removeItem(storageKey);
  snapshotRaw = null;
  snapshotUser = null;
}
