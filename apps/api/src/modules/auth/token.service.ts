import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import jwt, { type SignOptions } from "jsonwebtoken";
import { authConfig } from "../../config/auth";
import type { UserRole } from "../../models/user.model";

export type AccessTokenClaims = {
  sub: string;
  role: UserRole;
};

const durationMultipliers = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
} as const;

export function durationToMs(value: string): number {
  const match = /^(\d+)(s|m|h|d)$/.exec(value.trim());
  if (!match) {
    throw new Error(`Invalid duration: ${value}`);
  }
  const amount = match[1];
  const unit = match[2];
  if (!amount || (unit !== "s" && unit !== "m" && unit !== "h" && unit !== "d")) {
    throw new Error(`Invalid duration: ${value}`);
  }
  return Number(amount) * durationMultipliers[unit];
}

export function createRefreshToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function refreshHashesMatch(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  if (leftBuffer.length !== rightBuffer.length) return false;
  return timingSafeEqual(leftBuffer, rightBuffer);
}

export function signAccessToken(user: { id: string; role: UserRole }): string {
  const options: SignOptions = {
    subject: user.id,
    issuer: authConfig.issuer,
    audience: authConfig.audience,
    expiresIn: authConfig.accessExpiresIn as SignOptions["expiresIn"],
  };
  return jwt.sign({ role: user.role }, authConfig.accessSecret, options);
}

export function verifyAccessToken(token: string): AccessTokenClaims {
  const payload = jwt.verify(token, authConfig.accessSecret, {
    issuer: authConfig.issuer,
    audience: authConfig.audience,
  });
  if (typeof payload === "string" || typeof payload.sub !== "string") {
    throw new Error("Access token is missing a subject");
  }
  if (payload.role !== "user" && payload.role !== "admin") {
    throw new Error("Access token is missing a role");
  }
  return { sub: payload.sub, role: payload.role };
}
