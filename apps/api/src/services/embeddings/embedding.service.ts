import {
  classifyProviderError,
  EmbeddingError,
  type EmbeddingProvider,
  type ProviderErrorDiagnostics,
} from "./embedding-provider";
import type { EmbeddingErrorCategory, EmbeddingTask } from "./embedding.types";

export type EmbedRetryOptions = {
  maxRetries: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

export type BatchItem = {
  vector: number[] | null;
  action: "save" | "fail" | "release";
};

export type BatchResult = {
  items: BatchItem[];
  stop: boolean;
  category: EmbeddingErrorCategory | null;
  diagnostics: ProviderErrorDiagnostics | null;
};

const RETRYABLE = new Set<EmbeddingErrorCategory>(["rate_limit", "transient"]);

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function backoffDelay(attempt: number, random: number): number {
  const base = 1000 * 2 ** attempt;
  const jitter = Math.floor(random * 250);
  return Math.min(base + jitter, 30_000);
}

export async function withEmbeddingRetry<T>(operation: () => Promise<T>, options: EmbedRetryOptions): Promise<T> {
  const sleep = options.sleep ?? delay;
  const random = options.random ?? Math.random;
  let attempt = 0;
  for (;;) {
    try {
      return await operation();
    } catch (error: unknown) {
      const classified = classifyProviderError(error);
      if (!RETRYABLE.has(classified.category) || attempt >= options.maxRetries) {
        throw classified;
      }
      const delayMs = classified.retryAfterMs ?? backoffDelay(attempt, random());
      await sleep(delayMs);
      attempt += 1;
    }
  }
}

export async function embedTextBatch(
  provider: EmbeddingProvider,
  texts: string[],
  task: EmbeddingTask,
  options: EmbedRetryOptions,
): Promise<BatchResult> {
  if (texts.length === 0) return { items: [], stop: false, category: null, diagnostics: null };
  try {
    const vectors = await withEmbeddingRetry(() => provider.embed(task, texts), options);
    if (vectors.length !== texts.length) throw new EmbeddingError("malformed");
    return {
      items: vectors.map((vector) => ({ vector, action: "save" as const })),
      stop: false,
      category: null,
      diagnostics: null,
    };
  } catch (error: unknown) {
    const classified = classifyProviderError(error);
    if ((classified.category === "malformed" || classified.category === "invalid") && classified.splitsBatch && texts.length > 1) {
      return embedIndividually(provider, texts, task, options);
    }
    if (stopsBatch(classified)) {
      return {
        items: texts.map(() => ({ vector: null, action: "release" as const })),
        stop: true,
        category: classified.category,
        diagnostics: classified.diagnostics,
      };
    }
    return {
      items: texts.map(() => ({ vector: null, action: "fail" as const })),
      stop: false,
      category: classified.category,
      diagnostics: classified.diagnostics,
    };
  }
}

function stopsBatch(error: EmbeddingError): boolean {
  return (
    error.category === "auth" ||
    error.category === "rate_limit" ||
    error.category === "transient" ||
    error.category === "missing_key" ||
    !error.splitsBatch
  );
}

async function embedIndividually(
  provider: EmbeddingProvider,
  texts: string[],
  task: EmbeddingTask,
  options: EmbedRetryOptions,
): Promise<BatchResult> {
  const items: BatchItem[] = [];
  let failureCategory: EmbeddingErrorCategory | null = null;
  let diagnostics: ProviderErrorDiagnostics | null = null;
  for (let index = 0; index < texts.length; index += 1) {
    const text = texts[index] ?? "";
    try {
      const vectors = await withEmbeddingRetry(() => provider.embed(task, [text]), options);
      const vector = vectors[0];
      if (!vector || vectors.length !== 1) {
        items.push({ vector: null, action: "fail" });
        continue;
      }
      items.push({ vector, action: "save" });
    } catch (error: unknown) {
      const classified = classifyProviderError(error);
      if (stopsBatch(classified)) {
        for (let rest = index; rest < texts.length; rest += 1) {
          items.push({ vector: null, action: "release" });
        }
        return { items, stop: true, category: classified.category, diagnostics: classified.diagnostics };
      }
      items.push({ vector: null, action: "fail" });
      failureCategory ??= classified.category;
      diagnostics ??= classified.diagnostics;
    }
  }
  return { items, stop: false, category: failureCategory, diagnostics };
}

export async function embedQuery(text: string, provider: EmbeddingProvider, options: EmbedRetryOptions): Promise<number[]> {
  provider.assertConfigured();
  const vectors = await withEmbeddingRetry(() => provider.embed("RETRIEVAL_QUERY", [text]), options);
  const vector = vectors[0];
  if (!vector || vectors.length !== 1) throw new EmbeddingError("malformed");
  return vector;
}
