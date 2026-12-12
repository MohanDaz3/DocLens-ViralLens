import { scoreRetrieval, type RetrievedSection } from "./rag-metrics";

export function compareRetrievalStrategies(input: {
  expectedPages: number[];
  k: number;
  semantic: RetrievedSection[];
  keyword: RetrievedSection[];
  hybrid: RetrievedSection[];
}) {
  const semantic = scoreRetrieval(input.expectedPages, input.semantic, input.k);
  const keyword = scoreRetrieval(input.expectedPages, input.keyword, input.k);
  const hybrid = scoreRetrieval(input.expectedPages, input.hybrid, input.k);
  const semanticIds = new Set(input.semantic.map((hit) => hit.id));
  const keywordIds = new Set(input.keyword.map((hit) => hit.id));
  const overlap = [...semanticIds].filter((id) => keywordIds.has(id)).length;
  return {
    semantic,
    keyword,
    hybrid,
    overlap,
    hybridRecallDelta: delta(hybrid.recallAtK, semantic.recallAtK),
    hybridMrrDelta: delta(hybrid.reciprocalRank, semantic.reciprocalRank),
  };
}

function delta(hybrid: number | null, semantic: number | null): number | null {
  if (hybrid === null || semantic === null) return null;
  return hybrid - semantic;
}
