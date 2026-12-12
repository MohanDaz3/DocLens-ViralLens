import { assessEvidence } from "../modules/qa/evidence";
import type { EvidenceStrategy } from "../modules/qa/evidence.types";

export type EvidenceEvalQuestion = {
  id: string;
  question: string;
  expectedPages: number[];
};

export type EvidenceEvalRow = {
  id: string;
  strategy: EvidenceStrategy;
  decision: string;
  reason: string;
  eligiblePages: number[];
  rejectedPages: number[];
  generationPermitted: boolean;
  expectedPages: number[];
};

export function assessLabeledEvidence(input: {
  strategy: EvidenceStrategy;
  questions: EvidenceEvalQuestion[];
  pages: string[];
  documentId: string;
  ownerId: string;
  semanticMinScore: number;
}): EvidenceEvalRow[] {
  return input.questions.map((question) => {
    const assessment = assessEvidence({
      question: question.question,
      strategy: input.strategy,
      documentId: input.documentId,
      ownerId: input.ownerId,
      semanticMinScore: input.semanticMinScore,
      chunks: input.pages.map((page, index) => ({
        id: `page-${index + 1}`,
        documentId: input.documentId,
        pageNumber: index + 1,
        chunkIndex: 0,
        text: page,
        tokenCount: 24,
        score: input.strategy === "semantic" ? 0.82 : 0.032,
        semanticRank: input.strategy === "hybrid" ? index + 1 : null,
        keywordRank: input.strategy === "hybrid" ? index + 1 : null,
      })),
    });
    return {
      id: question.id,
      strategy: input.strategy,
      decision: assessment.decision,
      reason: assessment.reason,
      eligiblePages: assessment.eligibleChunks.map((chunk) => chunk.pageNumber),
      rejectedPages: assessment.rejectedChunks.map((chunk) => chunk.pageNumber),
      generationPermitted: assessment.assessmentMetadata.generationPermitted,
      expectedPages: question.expectedPages,
    };
  });
}
