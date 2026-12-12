import type { GenerationUsage } from "../../services/generation/generation.types";
import type { EvidenceAssessment } from "./evidence.types";
import type { AnswerSource } from "./qa.context";

export type AnswerResult = {
  documentId: string;
  question: string;
  answer: string;
  insufficientContext: boolean;
  clarification: boolean;
  sources: AnswerSource[];
  model: string;
  usage: GenerationUsage | null;
  partialRetrieval: boolean;
  evidence: Pick<EvidenceAssessment, "decision" | "reason" | "eligibleChunks" | "rejectedChunks" | "evidenceCoverage" | "conflicts" | "assessmentMetadata">;
};
