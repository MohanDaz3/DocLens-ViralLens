import type { RetrievalHit } from "./retrieval.types";

export const DEFAULT_RRF_K = 60;

export type FusionHit = RetrievalHit & {
  semanticRank: number | null;
  keywordRank: number | null;
  semanticScore: number | null;
  keywordScore: number | null;
  combinedScore: number;
};

export function reciprocalRankFusion(
  semantic: RetrievalHit[],
  keyword: RetrievalHit[],
  options: { k: number; limit: number },
): FusionHit[] {
  const k = Math.max(1, options.k);
  const limit = Math.max(1, Math.floor(options.limit));
  const merged = new Map<string, FusionHit>();
  addList(merged, semantic, "semantic", k);
  addList(merged, keyword, "keyword", k);
  return [...merged.values()]
    .sort((left, right) => right.combinedScore - left.combinedScore || left.id.localeCompare(right.id))
    .slice(0, limit);
}

function addList(merged: Map<string, FusionHit>, hits: RetrievalHit[], source: "semantic" | "keyword", k: number): void {
  const seen = new Set<string>();
  hits.forEach((hit, index) => {
    if (seen.has(hit.id)) return;
    seen.add(hit.id);
    const rank = index + 1;
    const current = merged.get(hit.id) ?? blank(hit);
    current.combinedScore += 1 / (k + rank);
    if (source === "semantic") {
      current.semanticRank = rank;
      current.semanticScore = hit.score;
    } else {
      current.keywordRank = rank;
      current.keywordScore = hit.score;
    }
    merged.set(hit.id, current);
  });
}

function blank(hit: RetrievalHit): FusionHit {
  return {
    ...hit,
    semanticRank: null,
    keywordRank: null,
    semanticScore: null,
    keywordScore: null,
    combinedScore: 0,
  };
}
