import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { z } from "zod";

function loadEnvFiles(): void {
  const candidates = [
    path.resolve(__dirname, "../.env"),
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../../.env"),
    path.resolve(__dirname, "../../.env"),
    path.resolve(__dirname, "../../../.env"),
  ];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    const resolved = path.normalize(candidate);
    if (seen.has(resolved) || !fs.existsSync(resolved)) {
      continue;
    }
    seen.add(resolved);
    dotenv.config({ path: resolved, quiet: true });
  }
}

loadEnvFiles();

const optionalString = z.preprocess((value) => {
  if (typeof value !== "string") {
    return value;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}, z.string().min(1).optional());

const mongodbUriSchema = z
  .string({ error: "MONGODB_URI is required" })
  .trim()
  .min(1, "MONGODB_URI is required")
  .refine((value) => !value.includes("<") && !value.includes(">"), {
    message:
      "MONGODB_URI still contains placeholder values. Replace <username>, <password>, and <cluster-url>.",
  })
  .refine((value) => /^mongodb(\+srv)?:\/\/\S+$/.test(value), {
    message:
      "MONGODB_URI must be a mongodb:// or mongodb+srv:// connection string",
  });

const documentSizeMb = z.preprocess((value) => {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}, z.coerce.number().int().positive().max(100).default(20));

function intEnv(fallback: number, min: number, max: number) {
  return z.preprocess((value) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  }, z.coerce.number().int().min(min).max(max).default(fallback));
}

function chunkNumber(fallback: number, max: number) {
  return z.preprocess((value) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  }, z.coerce.number().int().min(0).max(max).default(fallback));
}

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    PORT: z.coerce.number().int().positive().default(4000),
    WEB_ORIGIN: z.string().min(1).default("http://localhost:3000"),
    MONGODB_URI: mongodbUriSchema,
    OPENAI_API_KEY: optionalString,
    OPENAI_EMBEDDING_MODEL: optionalString,
    OPENAI_CHAT_MODEL: optionalString,
    DOCUMENT_STORAGE_PROVIDER: z.preprocess((value) => {
      if (typeof value !== "string") return value;
      const trimmed = value.trim();
      return trimmed.length === 0 ? undefined : trimmed;
    }, z.string().default("gridfs")),
    MAX_DOCUMENT_SIZE_MB: documentSizeMb,
    CHUNK_TARGET_TOKENS: chunkNumber(800, 8192),
    CHUNK_OVERLAP_TOKENS: chunkNumber(120, 2048),
    CHUNK_MIN_TOKENS: chunkNumber(40, 2048),
    CHUNK_ENCODING: z.preprocess((value) => {
      if (typeof value !== "string") return value;
      const trimmed = value.trim();
      return trimmed.length === 0 ? undefined : trimmed;
    }, z.enum(["cl100k_base", "o200k_base"]).default("cl100k_base")),
    GEMINI_API_KEY: optionalString,
    GEMINI_EMBEDDING_MODEL: z.preprocess((value) => {
      if (typeof value !== "string") return value;
      const trimmed = value.trim();
      return trimmed.length === 0 ? undefined : trimmed;
    }, z.string().min(1).default("gemini-embedding-001")),
    GEMINI_EMBEDDING_DIMENSIONS: intEnv(768, 768, 768),
    EMBEDDING_BATCH_SIZE: intEnv(8, 1, 100),
    EMBEDDING_CONCURRENCY: intEnv(1, 1, 4),
    EMBEDDING_BATCH_DELAY_MS: intEnv(1000, 0, 60_000),
    EMBEDDING_TIMEOUT_MS: intEnv(20_000, 1000, 120_000),
    EMBEDDING_MAX_RETRIES: intEnv(3, 0, 8),
  })
  .superRefine((value, context) => {
    if (value.CHUNK_TARGET_TOKENS < 1) {
      context.addIssue({
        code: "custom",
        path: ["CHUNK_TARGET_TOKENS"],
        message: "CHUNK_TARGET_TOKENS must be at least 1.",
      });
    }
    if (value.CHUNK_MIN_TOKENS < 1) {
      context.addIssue({
        code: "custom",
        path: ["CHUNK_MIN_TOKENS"],
        message: "CHUNK_MIN_TOKENS must be at least 1.",
      });
    }
    if (value.CHUNK_OVERLAP_TOKENS >= value.CHUNK_TARGET_TOKENS) {
      context.addIssue({
        code: "custom",
        path: ["CHUNK_OVERLAP_TOKENS"],
        message: "CHUNK_OVERLAP_TOKENS must be smaller than CHUNK_TARGET_TOKENS.",
      });
    }
    if (value.CHUNK_MIN_TOKENS > value.CHUNK_TARGET_TOKENS) {
      context.addIssue({
        code: "custom",
        path: ["CHUNK_MIN_TOKENS"],
        message: "CHUNK_MIN_TOKENS must not be larger than CHUNK_TARGET_TOKENS.",
      });
    }
    if (value.DOCUMENT_STORAGE_PROVIDER !== "gridfs") {
      context.addIssue({
        code: "custom",
        path: ["DOCUMENT_STORAGE_PROVIDER"],
        message:
          "DOCUMENT_STORAGE_PROVIDER must be gridfs. PDFs are stored in MongoDB GridFS, not on the local filesystem.",
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

export function formatEnvError(error: z.ZodError): string {
  const details = error.issues
    .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
    .join("\n");
  return `Invalid environment configuration:\n${details}`;
}

export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(formatEnvError(parsed.error));
  }
  return parsed.data;
}

export const env = parseEnv(process.env);
