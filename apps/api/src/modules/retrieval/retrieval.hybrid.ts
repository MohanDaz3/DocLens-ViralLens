import { HttpError } from "../../utils/http-error";
import { logger } from "../../utils/logger";
import type { KeywordSearchStore } from "./retrieval.keyword";
import { reciprocalRankFusion } from "./retrieval.rrf";
import { searchDocumentChunks, type RetrievalDeps, type SearchInput } from "./retrieval.service";
import type { RetrievalResult } from "./retrieval.types";

export type HybridDeps = {
  retrieval: RetrievalDeps;
  keywords: KeywordSearchStore;
  enabled: boolean;
  semanticCandidates: number;
  keywordCandidates: number;
  rrfK: number;
};

export type HybridSearchResult = RetrievalResult & {
  strategy: "semantic" | "hybrid";
  keywordStatus: "used" | "unavailable" | "failed" | "disabled";
};

export async function searchDocumentChunksHybrid(input: SearchInput, deps: HybridDeps): Promise<HybridSearchResult> {
  if (!deps.enabled) {
    const semantic = await searchDocumentChunks(input, deps.retrieval);
    return { ...semantic, strategy: "semantic", keywordStatus: "disabled" };
  }

  const semanticDeps: RetrievalDeps = {
    ...deps.retrieval,
    maxLimit: Math.max(deps.retrieval.maxLimit, deps.semanticCandidates),
    numCandidates: Math.max(deps.retrieval.numCandidates, deps.semanticCandidates),
  };
  const semanticPromise = searchDocumentChunks(
    { ...input, limit: deps.semanticCandidates },
    semanticDeps,
  );
  const keywordPromise = deps.keywords.search({
    ownerId: input.ownerId,
    documentId: input.documentId,
    query: input.query,
    limit: deps.keywordCandidates,
  });
  const [semanticOutcome, keywordOutcome] = await Promise.allSettled([semanticPromise, keywordPromise]);
  if (semanticOutcome.status === "rejected") throw semanticOutcome.reason;
  const semantic = semanticOutcome.value;
  if (keywordOutcome.status === "rejected") {
    const keywordStatus = keywordFailure(keywordOutcome.reason);
    logger.warn({ documentId: input.documentId, keywordStatus }, "Hybrid retrieval used semantic results");
    return {
      ...semantic,
      count: semantic.results.length,
      strategy: "semantic",
      keywordStatus,
    };
  }

  const limit = input.limit ?? deps.retrieval.defaultLimit;
  const fused = reciprocalRankFusion(semantic.results, keywordOutcome.value, {
    k: deps.rrfK,
    limit,
  }).map((hit) => ({ ...hit, score: hit.combinedScore }));
  return {
    documentId: semantic.documentId,
    query: semantic.query,
    count: fused.length,
    partial: semantic.partial,
    message: semantic.message,
    results: fused,
    strategy: "hybrid",
    keywordStatus: "used",
  };
}

function keywordFailure(error: unknown): "unavailable" | "failed" {
  if (error instanceof HttpError && error.statusCode === 503) return "unavailable";
  return "failed";
}
