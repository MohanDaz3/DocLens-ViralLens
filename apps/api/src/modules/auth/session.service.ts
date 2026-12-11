import { UserModel } from "../../models/user.model";
import type { UserRole } from "../../models/user.model";
import { HttpError } from "../../utils/http-error";
import type { PublicUser } from "./auth.types";
import { toPublicUser } from "./auth.service";
import {
  createRefreshToken,
  durationToMs,
  hashRefreshToken,
  signAccessToken,
} from "./token.service";
import { authConfig } from "../../config/auth";

export const REFRESH_REUSE_GRACE_MS = 15_000;

export type RefreshRecord = {
  hash: string;
  expiresAt: Date;
  previousHash: string | null;
  rotatedAt: Date | null;
};

export type SessionUser = {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  isActive: boolean;
  emailVerified: boolean;
  createdAt: Date;
  updatedAt: Date;
  refreshTokenHash: string | null;
  refreshTokenExpiresAt: Date | null;
  previousRefreshTokenHash: string | null;
  refreshRotatedAt: Date | null;
};

export type IssuedCredentials = {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
};

export type SessionStore = {
  saveLoginRefresh: (userId: string, record: RefreshRecord) => Promise<SessionUser | null>;
  rotateCurrent: (
    currentHash: string,
    next: RefreshRecord,
    now: Date,
  ) => Promise<SessionUser | null>;
  findByCurrentHash: (hash: string) => Promise<SessionUser | null>;
  findByPreviousHash: (hash: string) => Promise<SessionUser | null>;
  revoke: (userId: string) => Promise<void>;
  findById: (id: string) => Promise<SessionUser | null>;
};

function asRole(role: string): UserRole {
  return role === "admin" ? "admin" : "user";
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asDate(value: unknown): Date | null {
  return value instanceof Date ? value : null;
}

export function toSessionUser(user: {
  id: string;
  name: string;
  email: string;
  role: string;
  isActive: boolean;
  emailVerified: boolean;
  createdAt: Date;
  updatedAt: Date;
  get?: (path: string) => unknown;
  refreshTokenHash?: unknown;
  refreshTokenExpiresAt?: unknown;
  previousRefreshTokenHash?: unknown;
  refreshRotatedAt?: unknown;
}): SessionUser {
  const read = (path: string, fallback: unknown) =>
    user.get ? user.get(path) : fallback;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: asRole(user.role),
    isActive: user.isActive,
    emailVerified: user.emailVerified,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    refreshTokenHash: asString(read("refreshTokenHash", user.refreshTokenHash)),
    refreshTokenExpiresAt: asDate(read("refreshTokenExpiresAt", user.refreshTokenExpiresAt)),
    previousRefreshTokenHash: asString(
      read("previousRefreshTokenHash", user.previousRefreshTokenHash),
    ),
    refreshRotatedAt: asDate(read("refreshRotatedAt", user.refreshRotatedAt)),
  };
}

const secretSelect =
  "+refreshTokenHash +refreshTokenExpiresAt +previousRefreshTokenHash +refreshRotatedAt";

export const mongooseSessionStore: SessionStore = {
  async saveLoginRefresh(userId, record) {
    const user = await UserModel.findByIdAndUpdate(
      userId,
      {
        $set: {
          refreshTokenHash: record.hash,
          refreshTokenExpiresAt: record.expiresAt,
          previousRefreshTokenHash: record.previousHash,
          refreshRotatedAt: record.rotatedAt,
        },
      },
      { new: true },
    ).select(secretSelect);
    return user ? toSessionUser(user) : null;
  },

  async rotateCurrent(currentHash, next, now) {
    const user = await UserModel.findOneAndUpdate(
      {
        refreshTokenHash: currentHash,
        refreshTokenExpiresAt: { $gt: now },
        isActive: true,
      },
      {
        $set: {
          refreshTokenHash: next.hash,
          refreshTokenExpiresAt: next.expiresAt,
          previousRefreshTokenHash: currentHash,
          refreshRotatedAt: now,
        },
      },
      { new: true },
    ).select(secretSelect);
    return user ? toSessionUser(user) : null;
  },

  async findByCurrentHash(hash) {
    const user = await UserModel.findOne({ refreshTokenHash: hash }).select(secretSelect);
    return user ? toSessionUser(user) : null;
  },

  async findByPreviousHash(hash) {
    const user = await UserModel.findOne({ previousRefreshTokenHash: hash }).select(secretSelect);
    return user ? toSessionUser(user) : null;
  },

  async revoke(userId) {
    await UserModel.findByIdAndUpdate(userId, {
      $unset: {
        refreshTokenHash: 1,
        refreshTokenExpiresAt: 1,
        previousRefreshTokenHash: 1,
        refreshRotatedAt: 1,
      },
    });
  },

  async findById(id) {
    const user = await UserModel.findById(id).select(secretSelect);
    return user ? toSessionUser(user) : null;
  },
};

function issueAccessToken(user: SessionUser | PublicUser): string {
  return signAccessToken({ id: user.id, role: user.role });
}

export async function establishSession(
  user: PublicUser,
  store: SessionStore = mongooseSessionStore,
  now = new Date(),
): Promise<IssuedCredentials> {
  const refreshToken = createRefreshToken();
  const saved = await store.saveLoginRefresh(user.id, {
    hash: hashRefreshToken(refreshToken),
    expiresAt: new Date(now.getTime() + durationToMs(authConfig.refreshExpiresIn)),
    previousHash: null,
    rotatedAt: null,
  });
  if (!saved) {
    throw new HttpError(401, "Authentication required.");
  }
  return {
    user,
    accessToken: issueAccessToken(user),
    refreshToken,
  };
}

export async function rotatePresentedToken(
  token: string,
  store: SessionStore = mongooseSessionStore,
  now = new Date(),
): Promise<IssuedCredentials> {
  const presentedHash = hashRefreshToken(token);
  const refreshToken = createRefreshToken();
  const rotated = await store.rotateCurrent(
    presentedHash,
    {
      hash: hashRefreshToken(refreshToken),
      expiresAt: new Date(now.getTime() + durationToMs(authConfig.refreshExpiresIn)),
      previousHash: presentedHash,
      rotatedAt: now,
    },
    now,
  );

  if (rotated) {
    return {
      user: toPublicUser(rotated),
      accessToken: issueAccessToken(rotated),
      refreshToken,
    };
  }

  const current = await store.findByCurrentHash(presentedHash);
  if (current) {
    if (!current.isActive) {
      await store.revoke(current.id);
      throw new HttpError(403, "This account is inactive.");
    }
    await store.revoke(current.id);
    throw new HttpError(401, "Refresh token expired.");
  }

  const previous = await store.findByPreviousHash(presentedHash);
  if (previous) {
    const rotatedAt = previous.refreshRotatedAt?.getTime() ?? 0;
    if (now.getTime() - rotatedAt <= REFRESH_REUSE_GRACE_MS) {
      throw new HttpError(401, "Refresh token was already rotated.");
    }
    await store.revoke(previous.id);
    throw new HttpError(401, "Refresh token reuse detected.");
  }

  throw new HttpError(401, "Refresh token is invalid.");
}

export async function revokePresentedToken(
  token: string,
  store: SessionStore = mongooseSessionStore,
): Promise<void> {
  const presentedHash = hashRefreshToken(token);
  const current = await store.findByCurrentHash(presentedHash);
  if (current) {
    await store.revoke(current.id);
    return;
  }
  const previous = await store.findByPreviousHash(presentedHash);
  if (previous) {
    await store.revoke(previous.id);
  }
}
