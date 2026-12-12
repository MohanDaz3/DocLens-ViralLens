import type { DatabaseFailureCategory } from "../config/database-error";

export const READINESS_STATUSES = ["ready", "missing", "misconfigured", "unavailable", "not_checked"] as const;

export type ReadinessStatus = (typeof READINESS_STATUSES)[number];

export type VectorIndexInspection = {
  status: ReadinessStatus;
  name: string;
  existence: "verified" | "missing" | "not_checked";
  active: "verified" | "not_active" | "not_checked";
  definition: "verified" | "mismatch" | "not_independently_verified" | "not_checked";
  detail: string;
};

export type ReadinessReport = {
  mongodb: {
    status: ReadinessStatus;
    database: string | null;
    detail: string;
    failureCategory: DatabaseFailureCategory | null;
    errorName: string | null;
    errorCode: string | null;
  };
  documentChunks: { status: ReadinessStatus; present: boolean; detail: string };
  gridfs: { status: ReadinessStatus; detail: string };
  gemini: {
    status: ReadinessStatus;
    keyConfigured: boolean;
    embeddingModel: string | null;
    dimensions: number | null;
    generationModel: string | null;
    detail: string;
  };
  vectorIndex: VectorIndexInspection;
  keywordIndex: KeywordIndexInspection;
  hybrid: HybridInspection;
};

export type KeywordIndexInspection = {
  status: ReadinessStatus;
  name: string;
  existence: "verified" | "missing" | "not_checked";
  active: "verified" | "not_active" | "not_checked";
  definition: "verified" | "mismatch" | "not_independently_verified" | "not_checked";
  detail: string;
};

export type HybridInspection = {
  status: ReadinessStatus;
  strategy: "semantic" | "hybrid" | "unavailable";
  detail: string;
};

export type SearchIndexRecord = {
  name?: unknown;
  status?: unknown;
  latestDefinition?: unknown;
  definition?: unknown;
};

const ACTIVE = new Set(["READY", "ACTIVE"]);

export function inspectVectorIndex(indexes: SearchIndexRecord[] | null, indexName: string): VectorIndexInspection {
  if (indexes === null) {
    return {
      status: "not_checked",
      name: indexName,
      existence: "not_checked",
      active: "not_checked",
      definition: "not_checked",
      detail: "Vector Search was not inspected.",
    };
  }
  const match = indexes.find((index) => index.name === indexName);
  if (!match) {
    return {
      status: "missing",
      name: indexName,
      existence: "missing",
      active: "not_checked",
      definition: "not_checked",
      detail: `No search index named ${indexName} was found.`,
    };
  }
  const statusText = typeof match.status === "string" ? match.status.toUpperCase() : "";
  const active = ACTIVE.has(statusText);
  const definition = readDefinition(match);
  if (!definition) {
    return {
      status: active ? "ready" : "unavailable",
      name: indexName,
      existence: "verified",
      active: active ? "verified" : "not_active",
      definition: "not_independently_verified",
      detail: active
        ? "The index exists and is active. Its field definition was not returned."
        : "The index exists, but it is not active and its field definition was not returned.",
    };
  }
  const problems = definitionProblems(definition);
  if (problems.length > 0) {
    return {
      status: "misconfigured",
      name: indexName,
      existence: "verified",
      active: active ? "verified" : "not_active",
      definition: "mismatch",
      detail: problems.join(" "),
    };
  }
  if (!active) {
    return {
      status: "unavailable",
      name: indexName,
      existence: "verified",
      active: "not_active",
      definition: "verified",
      detail: "The index definition matches, but the index is not active yet.",
    };
  }
  return {
    status: "ready",
    name: indexName,
    existence: "verified",
    active: "verified",
    definition: "verified",
    detail: "The index is active and the vector definition matches.",
  };
}

export function inspectKeywordIndex(indexes: SearchIndexRecord[] | null, indexName: string): KeywordIndexInspection {
  if (indexes === null) {
    return {
      status: "not_checked",
      name: indexName,
      existence: "not_checked",
      active: "not_checked",
      definition: "not_checked",
      detail: "Keyword search was not inspected.",
    };
  }
  const match = indexes.find((index) => index.name === indexName);
  if (!match) {
    return {
      status: "missing",
      name: indexName,
      existence: "missing",
      active: "not_checked",
      definition: "not_checked",
      detail: `No search index named ${indexName} was found. Semantic retrieval remains available.`,
    };
  }
  const statusText = typeof match.status === "string" ? match.status.toUpperCase() : "";
  const active = ACTIVE.has(statusText);
  const definition = readDefinition(match);
  if (!definition) {
    return {
      status: active ? "ready" : "unavailable",
      name: indexName,
      existence: "verified",
      active: active ? "verified" : "not_active",
      definition: "not_independently_verified",
      detail: active
        ? "The keyword index exists and is active. Its mapping was not returned."
        : "The keyword index exists, but it is not active and its mapping was not returned.",
    };
  }
  const problems = keywordDefinitionProblems(definition);
  if (problems.length > 0) {
    return {
      status: "misconfigured",
      name: indexName,
      existence: "verified",
      active: active ? "verified" : "not_active",
      definition: "mismatch",
      detail: problems.join(" "),
    };
  }
  if (!active) {
    return {
      status: "unavailable",
      name: indexName,
      existence: "verified",
      active: "not_active",
      definition: "verified",
      detail: "The keyword index definition matches, but the index is not active yet.",
    };
  }
  return {
    status: "ready",
    name: indexName,
    existence: "verified",
    active: "verified",
    definition: "verified",
    detail: "The keyword index is active and the text mapping matches.",
  };
}

export function inspectHybridRetrieval(input: {
  enabled: boolean;
  vector: VectorIndexInspection;
  keyword: KeywordIndexInspection;
}): HybridInspection {
  if (input.vector.status === "not_checked" || input.keyword.status === "not_checked") {
    return {
      status: "not_checked",
      strategy: "unavailable",
      detail: "Retrieval indexes were not inspected.",
    };
  }
  if (!input.enabled) {
    return {
      status: input.vector.status === "ready" ? "ready" : input.vector.status,
      strategy: input.vector.status === "ready" ? "semantic" : "unavailable",
      detail: "Hybrid retrieval is disabled. Questions use semantic retrieval.",
    };
  }
  if (input.vector.status !== "ready") {
    return {
      status: input.vector.status,
      strategy: "unavailable",
      detail: "Semantic retrieval is not ready, so hybrid retrieval is not available.",
    };
  }
  if (input.keyword.status !== "ready") {
    return {
      status: "unavailable",
      strategy: "semantic",
      detail: "The keyword index is not ready. Questions use semantic retrieval and do not report hybrid search.",
    };
  }
  return {
    status: "ready",
    strategy: "hybrid",
    detail: "Semantic and keyword retrieval are ready. Questions combine them with reciprocal rank fusion.",
  };
}

function keywordDefinitionProblems(definition: Record<string, unknown>): string[] {
  const mappings = isRecord(definition.mappings) ? definition.mappings : null;
  const fields = mappings && isRecord(mappings.fields) ? mappings.fields : null;
  if (!fields) return ["The keyword index must map text, owner, and documentId."];
  const problems: string[] = [];
  if (!keywordTextField(fields.text)) problems.push("The text field must be a string mapping.");
  if (!isRecord(fields.owner) || fields.owner.type !== "objectId") problems.push("The owner field must be objectId.");
  if (!isRecord(fields.documentId) || fields.documentId.type !== "objectId") problems.push("The documentId field must be objectId.");
  return problems;
}

function keywordTextField(value: unknown): boolean {
  if (isRecord(value)) return value.type === "string";
  return Array.isArray(value) && value.some((field) => isRecord(field) && field.type === "string");
}

function readDefinition(index: SearchIndexRecord): Record<string, unknown> | null {
  const value = index.latestDefinition ?? index.definition;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function definitionProblems(definition: Record<string, unknown>): string[] {
  const fields = Array.isArray(definition.fields) ? definition.fields : null;
  if (!fields) return ["The index definition has no fields list."];
  const problems: string[] = [];
  const vector = fields.find((field) => isRecord(field) && field.type === "vector");
  if (!isRecord(vector) || vector.path !== "embedding") problems.push("The vector path must be embedding.");
  if (!isRecord(vector) || vector.numDimensions !== 768) problems.push("The vector must have 768 dimensions.");
  if (!isRecord(vector) || String(vector.similarity).toLowerCase() !== "cosine") {
    problems.push("The vector similarity must be cosine.");
  }
  for (const path of ["owner", "documentId"]) {
    const filter = fields.find((field) => isRecord(field) && field.type === "filter" && field.path === path);
    if (!filter) problems.push(`The index must filter on ${path}.`);
  }
  return problems;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export type GeminiReadinessInput = {
  keyConfigured: boolean;
  embeddingModel: string;
  dimensions: number;
  generationModel: string;
  embeddingProviderReady: boolean;
  generationProviderReady: boolean;
};

export function inspectGemini(input: GeminiReadinessInput): ReadinessReport["gemini"] {
  if (!input.keyConfigured) {
    return {
      status: "missing",
      keyConfigured: false,
      embeddingModel: input.embeddingModel || null,
      dimensions: input.dimensions,
      generationModel: input.generationModel || null,
      detail: "GEMINI_API_KEY is not configured.",
    };
  }
  if (input.dimensions !== 768 || !input.embeddingModel || !input.generationModel) {
    return {
      status: "misconfigured",
      keyConfigured: true,
      embeddingModel: input.embeddingModel || null,
      dimensions: input.dimensions,
      generationModel: input.generationModel || null,
      detail: "The embedding dimensions must be 768 and both model names must be set.",
    };
  }
  if (!input.embeddingProviderReady || !input.generationProviderReady) {
    return {
      status: "unavailable",
      keyConfigured: true,
      embeddingModel: input.embeddingModel,
      dimensions: input.dimensions,
      generationModel: input.generationModel,
      detail: "A Gemini provider could not be initialized.",
    };
  }
  return {
    status: "ready",
    keyConfigured: true,
    embeddingModel: input.embeddingModel,
    dimensions: input.dimensions,
    generationModel: input.generationModel,
    detail: "Gemini is configured. No generation request was made.",
  };
}

export function databaseNameFromUri(uri: string): string | null {
  const match = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^/?]+)/i.exec(uri);
  const name = match?.[1];
  return name && name.length > 0 ? decodeURIComponent(name) : null;
}
