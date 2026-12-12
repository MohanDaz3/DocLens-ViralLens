import type { RetrievalHit } from "../retrieval/retrieval.types";

export const EVIDENCE_DECISIONS = ["sufficient", "insufficient", "clarification_required", "conflicting"] as const;

export type EvidenceDecision = (typeof EVIDENCE_DECISIONS)[number];

export type EvidenceStrategy = "semantic" | "hybrid";

export type EvidenceChunk = RetrievalHit & {
  semanticRank?: number | null;
  keywordRank?: number | null;
  semanticScore?: number | null;
  keywordScore?: number | null;
  combinedScore?: number | null;
};

export type EvidenceChunkRef = {
  id: string;
  documentId: string;
  pageNumber: number;
  chunkIndex: number;
};

export type RejectedChunk = EvidenceChunkRef & {
  rejection: "wrong_document" | "empty_text" | "below_semantic_threshold" | "unrelated_to_question";
};

export type EvidenceConflict = {
  chunkIds: string[];
  summary: string;
};

export type EvidenceAssessment = {
  decision: EvidenceDecision;
  reason: string;
  clarificationQuestion: string | null;
  eligibleChunks: EvidenceChunkRef[];
  rejectedChunks: RejectedChunk[];
  evidenceCoverage: {
    parts: number;
    coveredParts: number;
  };
  conflicts: EvidenceConflict[];
  assessmentMetadata: {
    strategy: EvidenceStrategy;
    documentId: string;
    ownerId: string;
    retrievedCount: number;
    eligibleCount: number;
    rejectedCount: number;
    durationMs: number;
    semanticThreshold: number | null;
    generationPermitted: boolean;
  };
};

export type EvidenceInput = {
  question: string;
  strategy: EvidenceStrategy;
  chunks: EvidenceChunk[];
  documentId: string;
  ownerId: string;
  semanticMinScore: number;
};
