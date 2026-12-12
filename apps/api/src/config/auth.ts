import { z } from "zod";
import "./env";

const MIN_SECRET_LENGTH = 32;

const optionalDuration = (fallback: string) =>
  z.preprocess((value) => {
    if (typeof value !== "string") {
      return value;
    }
    const trimmed = value.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  }, z.string().min(1).default(fallback));

const secretSchema = z
  .string({ error: "is required" })
  .trim()
  .min(MIN_SECRET_LENGTH, `must be at least ${MIN_SECRET_LENGTH} characters`)
  .refine((value) => !/replace-with|change-?me|your-secret|example/i.test(value), {
    message: "must be a random secret, not a placeholder",
  });

const durationSchema = (fallback: string) =>
  optionalDuration(fallback).refine((value) => /^\d+(s|m|h|d)$/.test(value), {
    message: "must look like 15m, 7d, 12h, or 30s",
  });

const sameSiteSchema = z.enum(["lax", "strict", "none"]).default("lax");

const booleanFlag = z.preprocess((value) => {
  if (typeof value !== "string") return value;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0) return undefined;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  return value;
}, z.boolean().optional());

const authConfigSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).optional(),
    JWT_ACCESS_SECRET: secretSchema,
    JWT_REFRESH_SECRET: secretSchema,
    JWT_ACCESS_EXPIRES_IN: durationSchema("15m"),
    JWT_REFRESH_EXPIRES_IN: durationSchema("7d"),
    JWT_ISSUER: optionalDuration("doculens-api"),
    JWT_AUDIENCE: optionalDuration("doculens-web"),
    COOKIE_SAME_SITE: sameSiteSchema,
    COOKIE_SECURE: booleanFlag,
    COOKIE_DOMAIN: z.preprocess((value) => {
      if (typeof value !== "string") return value;
      const trimmed = value.trim();
      return trimmed.length === 0 ? undefined : trimmed;
    }, z.string().min(1).optional()),
  })
  .refine((value) => value.JWT_ACCESS_SECRET !== value.JWT_REFRESH_SECRET, {
    path: ["JWT_REFRESH_SECRET"],
    message: "must be different from JWT_ACCESS_SECRET",
  })
  .superRefine((value, context) => {
    const secure = value.COOKIE_SECURE ?? value.NODE_ENV === "production";
    if (value.COOKIE_SAME_SITE === "none" && !secure) {
      context.addIssue({
        code: "custom",
        path: ["COOKIE_SECURE"],
        message: "must be true when COOKIE_SAME_SITE is none",
      });
    }
  });

export type AuthConfig = {
  accessSecret: string;
  refreshSecret: string;
  accessExpiresIn: string;
  refreshExpiresIn: string;
  issuer: string;
  audience: string;
  cookieSameSite: "lax" | "strict" | "none";
  cookieSecure: boolean;
  cookieDomain?: string;
};

function cookieSameSite(source: NodeJS.ProcessEnv, parsed: "lax" | "strict" | "none"): "lax" | "strict" | "none" {
  const explicit = typeof source.COOKIE_SAME_SITE === "string" && source.COOKIE_SAME_SITE.trim().length > 0;
  if (!explicit && source.VERCEL === "1") return "none";
  return parsed;
}

function cookieSecure(
  source: NodeJS.ProcessEnv,
  parsed: { COOKIE_SECURE?: boolean; NODE_ENV?: "development" | "test" | "production"; COOKIE_SAME_SITE: "lax" | "strict" | "none" },
): boolean {
  const sameSite = cookieSameSite(source, parsed.COOKIE_SAME_SITE);
  const secure = parsed.COOKIE_SECURE ?? (parsed.NODE_ENV === "production" || sameSite === "none");
  if (sameSite === "none" && !secure) {
    throw new Error("Invalid authentication configuration:\nCOOKIE_SECURE: must be true when COOKIE_SAME_SITE is none");
  }
  return secure;
}

export function parseAuthConfig(source: NodeJS.ProcessEnv): AuthConfig {
  const parsed = authConfigSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid authentication configuration:\n${details}`);
  }

  return {
    accessSecret: parsed.data.JWT_ACCESS_SECRET,
    refreshSecret: parsed.data.JWT_REFRESH_SECRET,
    accessExpiresIn: parsed.data.JWT_ACCESS_EXPIRES_IN,
    refreshExpiresIn: parsed.data.JWT_REFRESH_EXPIRES_IN,
    issuer: parsed.data.JWT_ISSUER,
    audience: parsed.data.JWT_AUDIENCE,
    cookieSameSite: cookieSameSite(source, parsed.data.COOKIE_SAME_SITE),
    cookieSecure: cookieSecure(source, parsed.data),
    cookieDomain: parsed.data.COOKIE_DOMAIN,
  };
}

export const authConfig = parseAuthConfig(process.env);
