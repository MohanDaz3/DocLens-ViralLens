import { z } from "zod";
import { EVIDENCE_DECISIONS, type EvidenceAssessment } from "./evidence.types";

const chunkRef = z.object({
  id: z.string().min(1),
  documentId: z.string().min(1),
  pageNumber: z.number().int().positive(),
  chunkIndex: z.number().int().nonnegative(),
});

const assessmentSchema = z.object({
  decision: z.enum(EVIDENCE_DECISIONS),
  reason: z.string().min(1).max(200),
  clarificationQuestion: z.string().min(1).max(240).nullable(),
  eligibleChunks: z.array(chunkRef),
  rejectedChunks: z.array(chunkRef.extend({
    rejection: z.enum(["wrong_document", "empty_text", "below_semantic_threshold", "unrelated_to_question"]),
  })),
  evidenceCoverage: z.object({
    parts: z.number().int().nonnegative(),
    coveredParts: z.number().int().nonnegative(),
  }),
  conflicts: z.array(z.object({
    chunkIds: z.array(z.string().min(1)).min(2),
    summary: z.string().min(1).max(160),
  })),
  assessmentMetadata: z.object({
    strategy: z.enum(["semantic", "hybrid"]),
    documentId: z.string().min(1),
    ownerId: z.string().min(1),
    retrievedCount: z.number().int().nonnegative(),
    eligibleCount: z.number().int().nonnegative(),
    rejectedCount: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
    semanticThreshold: z.number().nullable(),
    generationPermitted: z.boolean(),
  }),
});

export function parseEvidenceAssessment(value: EvidenceAssessment): EvidenceAssessment {
  return assessmentSchema.parse(value);
}
