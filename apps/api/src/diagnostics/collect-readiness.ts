import mongoose from "mongoose";
import { env } from "../config/env";
import { connectToDatabase, disconnectFromDatabase } from "../config/database";
import { connectionFailure, type DatabaseConnectionFailure } from "../config/database-error";
import { PDF_BUCKET_NAME } from "../storage/gridfs-storage";
import { createGeminiEmbeddingProvider } from "../services/embeddings/gemini-embedding.provider";
import { createGeminiGenerationProvider } from "../services/generation/gemini-generation.provider";
import {
  databaseNameFromUri,
  inspectGemini,
  inspectHybridRetrieval,
  inspectKeywordIndex,
  inspectVectorIndex,
  type ReadinessReport,
  type SearchIndexRecord,
} from "./readiness";

const INDEX_TIMEOUT_MS = 8_000;

const silentLog = {
  info() {},
  error() {},
};

export async function collectReadiness(): Promise<ReadinessReport> {
  const database = databaseNameFromUri(env.MONGODB_URI);
  const gemini = inspectConfiguredGemini();
  try {
    await connectToDatabase(undefined, silentLog);
  } catch (error: unknown) {
    return disconnectedReport(database, gemini, connectionFailure(error, env.MONGODB_URI));
  }

  try {
    const db = mongoose.connection.db;
    if (!db || mongoose.connection.readyState !== 1) return disconnectedReport(database, gemini);
    const names = await listNames(db);
    const chunksPresent = names.includes("documentChunks");
    const gridfs = await gridfsStatus(db, names);
    const indexes = chunksPresent ? await listIndexes() : [];
    const vectorIndex = chunksPresent
      ? inspectVectorIndex(indexes, env.VECTOR_SEARCH_INDEX)
      : inspectVectorIndex(null, env.VECTOR_SEARCH_INDEX);
    const keywordIndex = chunksPresent
      ? inspectKeywordIndex(indexes, env.KEYWORD_SEARCH_INDEX)
      : inspectKeywordIndex(null, env.KEYWORD_SEARCH_INDEX);
    return {
      mongodb: mongodbReport(
        "ready",
        database,
        database === "doculens" ? "Connected to doculens." : "Connected, but the database name is not doculens.",
      ),
      documentChunks: {
        status: chunksPresent ? "ready" : "missing",
        present: chunksPresent,
        detail: chunksPresent
          ? "The documentChunks collection is accessible."
          : "The documentChunks collection has not been created yet.",
      },
      gridfs,
      gemini,
      vectorIndex,
      keywordIndex,
      hybrid: inspectHybridRetrieval({ enabled: env.HYBRID_SEARCH_ENABLED, vector: vectorIndex, keyword: keywordIndex }),
    };
  } catch {
    return {
      ...disconnectedReport(database, gemini),
      mongodb: mongodbReport("unavailable", database, "MongoDB could not be inspected."),
    };
  } finally {
    await disconnectFromDatabase(undefined, silentLog);
  }
}

function inspectConfiguredGemini(): ReadinessReport["gemini"] {
  const keyConfigured = Boolean(env.GEMINI_API_KEY);
  let embeddingProviderReady = false;
  let generationProviderReady = false;
  if (keyConfigured) {
    try {
      createGeminiEmbeddingProvider({
        apiKey: env.GEMINI_API_KEY,
        model: env.GEMINI_EMBEDDING_MODEL,
        dimensions: env.GEMINI_EMBEDDING_DIMENSIONS,
        timeoutMs: env.EMBEDDING_TIMEOUT_MS,
      }).assertConfigured();
      embeddingProviderReady = true;
    } catch {
      embeddingProviderReady = false;
    }
    try {
      createGeminiGenerationProvider({
        apiKey: env.GEMINI_API_KEY,
        model: env.GEMINI_GENERATION_MODEL,
        timeoutMs: env.GEMINI_GENERATION_TIMEOUT_MS,
      }).assertConfigured();
      generationProviderReady = true;
    } catch {
      generationProviderReady = false;
    }
  }
  return inspectGemini({
    keyConfigured,
    embeddingModel: env.GEMINI_EMBEDDING_MODEL,
    dimensions: env.GEMINI_EMBEDDING_DIMENSIONS,
    generationModel: env.GEMINI_GENERATION_MODEL,
    embeddingProviderReady,
    generationProviderReady,
  });
}

function mongodbReport(
  status: ReadinessReport["mongodb"]["status"],
  database: string | null,
  detail: string,
  failure: DatabaseConnectionFailure | null = null,
): ReadinessReport["mongodb"] {
  return {
    status,
    database,
    detail: failure?.detail ?? detail,
    failureCategory: failure?.category ?? null,
    errorName: failure?.name ?? null,
    errorCode: failure?.code ?? null,
  };
}

function disconnectedReport(
  database: string | null,
  gemini: ReadinessReport["gemini"],
  failure: DatabaseConnectionFailure | null = null,
): ReadinessReport {
  return {
    mongodb: mongodbReport("unavailable", database, "MongoDB could not be reached.", failure),
    documentChunks: { status: "not_checked", present: false, detail: "Not checked because MongoDB is unavailable." },
    gridfs: { status: "not_checked", detail: "Not checked because MongoDB is unavailable." },
    gemini,
    vectorIndex: inspectVectorIndex(null, env.VECTOR_SEARCH_INDEX),
    keywordIndex: inspectKeywordIndex(null, env.KEYWORD_SEARCH_INDEX),
    hybrid: inspectHybridRetrieval({
      enabled: env.HYBRID_SEARCH_ENABLED,
      vector: inspectVectorIndex(null, env.VECTOR_SEARCH_INDEX),
      keyword: inspectKeywordIndex(null, env.KEYWORD_SEARCH_INDEX),
    }),
  };
}

async function listNames(db: NonNullable<typeof mongoose.connection.db>): Promise<string[]> {
  const listed = await db.listCollections({}, { nameOnly: true }).toArray();
  return listed.map((entry) => entry.name);
}

async function gridfsStatus(
  db: NonNullable<typeof mongoose.connection.db>,
  names: string[],
): Promise<ReadinessReport["gridfs"]> {
  try {
    const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: PDF_BUCKET_NAME });
    await withTimeout(bucket.find({}, { limit: 1, projection: { _id: 1 } }).toArray(), INDEX_TIMEOUT_MS);
    const present = names.includes(`${PDF_BUCKET_NAME}.files`);
    return {
      status: "ready",
      detail: present ? "The pdfFiles bucket is accessible." : "The pdfFiles bucket can be opened. No files have been stored yet.",
    };
  } catch {
    return { status: "unavailable", detail: "The pdfFiles bucket could not be opened." };
  }
}

async function listIndexes(): Promise<SearchIndexRecord[] | null> {
  try {
    const collection = mongoose.connection.collection("documentChunks");
    const cursor = collection.listSearchIndexes();
    const rows = await withTimeout(cursor.toArray(), INDEX_TIMEOUT_MS);
    return rows as SearchIndexRecord[];
  } catch {
    return null;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
