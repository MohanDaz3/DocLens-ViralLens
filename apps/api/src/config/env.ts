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

function floatEnv(fallback: number, min: number, max: number) {
  return z.preprocess((value) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  }, z.coerce.number().min(min).max(max).default(fallback));
}

function intEnv(fallback: number, min: number, max: number) {
  return z.preprocess((value) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  }, z.coerce.number().int().min(min).max(max).default(fallback));
}

function boolEnv(fallback: boolean) {
  return z.preprocess((value) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim().toLowerCase();
    if (trimmed.length === 0) return undefined;
    if (trimmed === "true" || trimmed === "1") return true;
    if (trimmed === "false" || trimmed === "0") return false;
    return value;
  }, z.boolean().default(fallback));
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
    VECTOR_SEARCH_INDEX: z.preprocess((value) => {
      if (typeof value !== "string") return value;
      const trimmed = value.trim();
      return trimmed.length === 0 ? undefined : trimmed;
    }, z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,127}$/).default("documentChunks_vector")),
    VECTOR_SEARCH_NUM_CANDIDATES: intEnv(150, 1, 1000),
    VECTOR_SEARCH_DEFAULT_LIMIT: intEnv(5, 1, 20),
    VECTOR_SEARCH_MAX_LIMIT: intEnv(10, 1, 20),
    VECTOR_SEARCH_TIMEOUT_MS: intEnv(10_000, 1000, 30_000),
    KEYWORD_SEARCH_INDEX: z.preprocess((value) => {
      if (typeof value !== "string") return value;
      const trimmed = value.trim();
      return trimmed.length === 0 ? undefined : trimmed;
    }, z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,127}$/).default("documentChunks_text")),
    HYBRID_SEARCH_ENABLED: boolEnv(true),
    HYBRID_SEMANTIC_CANDIDATES: intEnv(20, 1, 20),
    HYBRID_KEYWORD_CANDIDATES: intEnv(20, 1, 20),
    HYBRID_RRF_K: intEnv(60, 1, 1000),
    GEMINI_GENERATION_MODEL: z.preprocess((value) => {
      if (typeof value !== "string") return value;
      const trimmed = value.trim();
      return trimmed.length === 0 ? undefined : trimmed;
    }, z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/).default("gemini-3.5-flash")),
    GEMINI_GENERATION_TEMPERATURE: floatEnv(0.2, 0, 1),
    GEMINI_MAX_OUTPUT_TOKENS: intEnv(1024, 128, 4096),
    GEMINI_GENERATION_TIMEOUT_MS: intEnv(30_000, 1000, 120_000),
    GEMINI_THINKING_BUDGET: intEnv(0, 0, 8_192),
    GEMINI_INCLUDE_THOUGHTS: boolEnv(false),
    GEMINI_GENERATION_MAX_ATTEMPTS: intEnv(2, 1, 3),
    RAG_EVAL_ROUNDS: intEnv(3, 1, 5),
    CONVERSATION_HISTORY_TURNS: intEnv(6, 1, 12),
    CONVERSATION_STALE_MS: intEnv(45_000, 1000, 180_000),
    RAG_NUM_CANDIDATES: intEnv(150, 1, 1000),
    RAG_MAX_CHUNKS: intEnv(4, 1, 8),
    RAG_MIN_SCORE: floatEnv(0.5, 0, 1),
    RAG_MAX_CONTEXT_CHARS: intEnv(12_000, 200, 50_000),
    RAG_MAX_QUESTION_CHARS: intEnv(2000, 1, 4000),
    RAG_EXCERPT_CHARS: intEnv(280, 40, 1000),
    PROCESSING_WORKER_SECRET: optionalString,
    PROCESSING_JOB_LEASE_MS: intEnv(process.env.VERCEL === "1" ? 90_000 : 600_000, 30_000, 900_000),
    PROCESSING_JOB_MAX_ATTEMPTS: intEnv(3, 1, 5),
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
    if (value.VECTOR_SEARCH_DEFAULT_LIMIT > value.VECTOR_SEARCH_MAX_LIMIT) {
      context.addIssue({
        code: "custom",
        path: ["VECTOR_SEARCH_DEFAULT_LIMIT"],
        message: "VECTOR_SEARCH_DEFAULT_LIMIT must not be larger than VECTOR_SEARCH_MAX_LIMIT.",
      });
    }
    if (value.RAG_MAX_CHUNKS > value.VECTOR_SEARCH_MAX_LIMIT) {
      context.addIssue({
        code: "custom",
        path: ["RAG_MAX_CHUNKS"],
        message: "RAG_MAX_CHUNKS must not be larger than VECTOR_SEARCH_MAX_LIMIT.",
      });
    }
    if (value.RAG_NUM_CANDIDATES < value.RAG_MAX_CHUNKS) {
      context.addIssue({
        code: "custom",
        path: ["RAG_NUM_CANDIDATES"],
        message: "RAG_NUM_CANDIDATES must be at least RAG_MAX_CHUNKS.",
      });
    }
    if (value.VECTOR_SEARCH_NUM_CANDIDATES < value.VECTOR_SEARCH_MAX_LIMIT) {
      context.addIssue({
        code: "custom",
        path: ["VECTOR_SEARCH_NUM_CANDIDATES"],
        message: "VECTOR_SEARCH_NUM_CANDIDATES must be at least VECTOR_SEARCH_MAX_LIMIT.",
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
