import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { z } from "zod";

function loadEnvFiles(): void {
  const candidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../../.env"),
    path.resolve(__dirname, "../../../.env"),
    path.resolve(__dirname, "../../.env"),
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

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  WEB_ORIGIN: z.string().min(1).default("http://localhost:3000"),
  MONGODB_URI: mongodbUriSchema,
  JWT_ACCESS_SECRET: optionalString,
  JWT_REFRESH_SECRET: optionalString,
  OPENAI_API_KEY: optionalString,
  OPENAI_EMBEDDING_MODEL: optionalString,
  OPENAI_CHAT_MODEL: optionalString,
  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  STORAGE_LOCAL_PATH: z.string().min(1).default("./uploads"),
  STORAGE_BUCKET: optionalString,
  STORAGE_REGION: optionalString,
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
