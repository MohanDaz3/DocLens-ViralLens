import { GoogleGenAI } from "@google/genai";
import { assertEmbeddingVector, classifyProviderError, EmbeddingError, type EmbeddingProvider } from "./embedding-provider";
import type { EmbeddingTask } from "./embedding.types";

export type GeminiEmbeddingResponse = {
  embeddings?: {
    values?: number[];
    statistics?: { truncated?: boolean };
  }[];
};

export type GeminiEmbeddingRequest = {
  model: string;
  contents: string[];
  config: {
    taskType: EmbeddingTask;
    outputDimensionality: number;
    autoTruncate: false;
    abortSignal: AbortSignal;
    httpOptions: {
      timeout: number;
      retryOptions: { attempts: 1 };
    };
  };
};

export interface GeminiEmbeddingClient {
  embedContent(params: GeminiEmbeddingRequest): Promise<GeminiEmbeddingResponse>;
}

export type GeminiEmbeddingOptions = {
  apiKey: string | undefined;
  model: string;
  dimensions: number;
  timeoutMs: number;
  client?: GeminiEmbeddingClient;
};

export function createGeminiEmbeddingProvider(options: GeminiEmbeddingOptions): EmbeddingProvider {
  let client = options.client;

  return {
    model: options.model,
    dimensions: options.dimensions,
    assertConfigured() {
      if (!options.apiKey && !options.client) {
        throw new EmbeddingError("missing_key");
      }
    },
    async embed(task, texts) {
      if (!options.apiKey && !client) throw new EmbeddingError("missing_key");
      if (texts.length === 0) throw new EmbeddingError("invalid");
      const active = client ?? createGeminiClient(options.apiKey ?? "", options.timeoutMs);
      client = active;
      try {
        const response = await active.embedContent({
          model: options.model,
          contents: texts,
          config: {
            taskType: task,
            outputDimensionality: options.dimensions,
            autoTruncate: false,
            abortSignal: AbortSignal.timeout(options.timeoutMs),
            httpOptions: {
              timeout: options.timeoutMs,
              retryOptions: { attempts: 1 },
            },
          },
        });
        return readEmbeddings(response, texts.length, options.dimensions);
      } catch (error: unknown) {
        throw classifyProviderError(error);
      }
    },
  };
}

export function readEmbeddings(response: GeminiEmbeddingResponse, expected: number, dimensions: number): number[][] {
  const embeddings = response.embeddings;
  if (!embeddings || embeddings.length !== expected) {
    throw new EmbeddingError("malformed");
  }
  return embeddings.map((embedding) => {
    if (embedding.statistics?.truncated) throw new EmbeddingError("malformed");
    return assertEmbeddingVector(embedding.values, dimensions);
  });
}

function createGeminiClient(apiKey: string, timeoutMs: number): GeminiEmbeddingClient {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: timeoutMs,
      retryOptions: { attempts: 1 },
    },
  });
  return {
    embedContent: (params) => ai.models.embedContent(params),
  };
}
