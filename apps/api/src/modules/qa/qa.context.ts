import type { RetrievalHit } from "../retrieval/retrieval.types";
import { INSUFFICIENT_ANSWER } from "../../services/generation/generation.types";

export type AnswerSource = {
  chunkId: string;
  pageNumber: number;
  chunkIndex: number;
  excerpt: string;
};

export type ContextSelection = {
  sources: RetrievalHit[];
  droppedForScore: number;
  droppedForSize: number;
};

// Highest-scoring chunks are kept whole. The first eligible chunk is always kept,
// even when it is longer than the budget, so a relevant section is not cut in half.
// Later chunks are added only when the entire chunk still fits.
export function selectContext(
  hits: RetrievalHit[],
  documentId: string,
  options: { minScore: number; maxChars: number },
): ContextSelection {
  const ranked = hits
    .filter((hit) => hit.documentId === documentId)
    .sort((left, right) => right.score - left.score);
  const eligible = ranked.filter((hit) => Number.isFinite(hit.score) && hit.score >= options.minScore);
  const droppedForScore = ranked.length - eligible.length;
  const sources: RetrievalHit[] = [];
  let used = 0;
  let droppedForSize = 0;
  for (const hit of eligible) {
    if (sources.length === 0) {
      sources.push(hit);
      used += hit.text.length;
      continue;
    }
    if (used + hit.text.length > options.maxChars) {
      droppedForSize = eligible.length - sources.length;
      break;
    }
    sources.push(hit);
    used += hit.text.length;
  }
  return { sources, droppedForScore, droppedForSize };
}

export function excerptOf(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  const slice = normalized.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace > Math.floor(maxChars * 0.6) ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}…`;
}

export function citationsFromAnswer(
  citationIds: string[],
  sources: RetrievalHit[],
  documentId: string,
  excerptChars: number,
): { sources: AnswerSource[]; valid: boolean } {
  const byId = new Map(sources.filter((source) => source.documentId === documentId).map((source) => [source.id, source]));
  const seen = new Set<string>();
  const cited: AnswerSource[] = [];
  for (const id of citationIds) {
    if (seen.has(id)) continue;
    const source = byId.get(id);
    if (!source) continue;
    seen.add(id);
    cited.push({
      chunkId: source.id,
      pageNumber: source.pageNumber,
      chunkIndex: source.chunkIndex,
      excerpt: excerptOf(source.text, excerptChars),
    });
  }
  return { sources: cited, valid: cited.length > 0 };
}

export function groundedAnswer(
  answer: string,
  insufficientContext: boolean,
  citationIds: string[],
  sources: RetrievalHit[],
  documentId: string,
  excerptChars: number,
): { answer: string; insufficientContext: boolean; sources: AnswerSource[] } {
  const citations = citationsFromAnswer(citationIds, sources, documentId, excerptChars);
  const text = answer.trim();
  if (insufficientContext || text.length === 0) {
    return {
      answer: text.length > 0 ? text : INSUFFICIENT_ANSWER,
      insufficientContext: true,
      sources: citations.sources,
    };
  }
  if (!citations.valid) {
    return {
      answer: INSUFFICIENT_ANSWER,
      insufficientContext: true,
      sources: [],
    };
  }
  return {
    answer: text,
    insufficientContext: false,
    sources: citations.sources,
  };
}
