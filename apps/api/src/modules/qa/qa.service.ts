import { generationFailureFields, GenerationError, type GenerationProvider } from "../../services/generation/generation-provider";
import { INSUFFICIENT_ANSWER } from "../../services/generation/generation.types";
import { HttpError } from "../../utils/http-error";
import { logger } from "../../utils/logger";
import { searchDocumentChunksHybrid, type HybridDeps, type HybridSearchResult } from "../retrieval/retrieval.hybrid";
import { searchDocumentChunks, type RetrievalDeps } from "../retrieval/retrieval.service";
import type { RetrievalResult } from "../retrieval/retrieval.types";
import { assessEvidence } from "./evidence";
import type { EvidenceAssessment, EvidenceStrategy } from "./evidence.types";
import { excerptOf, groundedAnswer, selectContext } from "./qa.context";
import { ANSWER_SYSTEM_INSTRUCTION } from "./qa.prompt";
import type { AnswerResult } from "./qa.types";
import { parseQuestion } from "./qa.validation";

const CONFLICT_ANSWER = "The retrieved sections do not agree, so there is not a single answer.";

export type QaDeps = {
  retrieval: RetrievalDeps;
  generator: GenerationProvider;
  maxChunks: number;
  minScore: number;
  maxContextChars: number;
  maxQuestionChars: number;
  excerptChars: number;
  numCandidates: number;
  temperature: number;
  maxOutputTokens: number;
  hybrid?: HybridDeps;
};

export type AnswerInput = {
  ownerId: string;
  documentId: string;
  question: string;
  retrievalQuery?: string;
  history?: { role: "user" | "assistant"; content: string }[];
};

// A later worker can call answerDocumentQuestion with an owner id and a document id.
// The owner id must come from the authenticated user. Answers are not stored.
export async function answerDocumentQuestion(input: AnswerInput, deps: QaDeps): Promise<AnswerResult> {
  const question = parseQuestion({ question: input.question }, deps.maxQuestionChars);
  const query = input.retrievalQuery?.trim() || question;
  const retrievalDeps: RetrievalDeps = {
    ...deps.retrieval,
    numCandidates: Math.max(deps.numCandidates, deps.maxChunks),
    maxLimit: Math.max(deps.retrieval.maxLimit, deps.maxChunks),
  };
  const retrieved = deps.hybrid
    ? await searchDocumentChunksHybrid(
      { ownerId: input.ownerId, documentId: input.documentId, query, limit: deps.maxChunks },
      { ...deps.hybrid, retrieval: retrievalDeps },
    )
    : await searchDocumentChunks(
      { ownerId: input.ownerId, documentId: input.documentId, query, limit: deps.maxChunks },
      retrievalDeps,
    );
  const strategy = retrievalStrategy(retrieved);
  const assessment = assessEvidence({
    question,
    strategy,
    chunks: retrieved.results,
    documentId: input.documentId,
    ownerId: input.ownerId,
    semanticMinScore: deps.minScore,
  });
  logger.info({
    documentId: input.documentId,
    strategy,
    retrievedChunks: assessment.assessmentMetadata.retrievedCount,
    eligibleChunks: assessment.assessmentMetadata.eligibleCount,
    rejectedChunks: assessment.assessmentMetadata.rejectedCount,
    decision: assessment.decision,
    reason: assessment.reason,
    durationMs: Math.round(assessment.assessmentMetadata.durationMs),
  }, "Evidence assessment");
  if (assessment.decision !== "sufficient") {
    return abstain(input.documentId, question, retrieved, deps, assessment);
  }
  const eligibleIds = new Set(assessment.eligibleChunks.map((chunk) => chunk.id));
  const context = selectContext(
    retrieved.results.filter((hit) => eligibleIds.has(hit.id)),
    input.documentId,
    { minScore: 0, maxChars: deps.maxContextChars },
  );
  if (context.sources.length === 0) {
    return abstain(input.documentId, question, retrieved, deps, {
      ...assessment,
      decision: "insufficient",
      reason: "no_eligible_context",
      assessmentMetadata: { ...assessment.assessmentMetadata, generationPermitted: false, eligibleCount: 0 },
    });
  }

  let generated;
  try {
    deps.generator.assertConfigured();
    generated = await deps.generator.generate({
      systemInstruction: ANSWER_SYSTEM_INSTRUCTION,
      question,
      sources: context.sources.map((source) => ({
        chunkId: source.id,
        documentId: source.documentId,
        pageNumber: source.pageNumber,
        chunkIndex: source.chunkIndex,
        text: source.text,
      })),
      temperature: deps.temperature,
      maxOutputTokens: deps.maxOutputTokens,
      history: input.history,
    });
  } catch (error: unknown) {
    throw generationHttpError(error, input.documentId);
  }

  const grounded = groundedAnswer(
    generated.answer,
    generated.insufficientContext,
    generated.citationIds,
    context.sources,
    input.documentId,
    deps.excerptChars,
  );
  return {
    documentId: input.documentId,
    question,
    answer: grounded.answer,
    insufficientContext: grounded.insufficientContext,
    clarification: false,
    sources: grounded.sources,
    model: generated.model,
    usage: generated.usage,
    partialRetrieval: retrieved.partial,
    evidence: evidenceView(assessment),
  };
}

function retrievalStrategy(retrieved: RetrievalResult | HybridSearchResult): EvidenceStrategy {
  return "strategy" in retrieved && retrieved.strategy === "hybrid" ? "hybrid" : "semantic";
}

function evidenceView(assessment: EvidenceAssessment): AnswerResult["evidence"] {
  return {
    decision: assessment.decision,
    reason: assessment.reason,
    eligibleChunks: assessment.eligibleChunks,
    rejectedChunks: assessment.rejectedChunks,
    evidenceCoverage: assessment.evidenceCoverage,
    conflicts: assessment.conflicts,
    assessmentMetadata: assessment.assessmentMetadata,
  };
}

function abstain(
  documentId: string,
  question: string,
  retrieved: RetrievalResult,
  deps: QaDeps,
  assessment: EvidenceAssessment,
): AnswerResult {
  const conflicting = assessment.decision === "conflicting";
  const clarifying = assessment.decision === "clarification_required";
  const cited = new Set(conflicting ? assessment.conflicts.flatMap((conflict) => conflict.chunkIds) : []);
  return {
    documentId,
    question,
    answer: clarifying ? assessment.clarificationQuestion ?? INSUFFICIENT_ANSWER : conflicting ? CONFLICT_ANSWER : INSUFFICIENT_ANSWER,
    insufficientContext: !clarifying && !conflicting,
    clarification: clarifying,
    sources: conflicting
      ? retrieved.results.filter((hit) => cited.has(hit.id) && hit.documentId === documentId).map((hit) => ({
        chunkId: hit.id,
        pageNumber: hit.pageNumber,
        chunkIndex: hit.chunkIndex,
        excerpt: excerptOf(hit.text, deps.excerptChars),
      }))
      : [],
    model: deps.generator.model,
    usage: null,
    partialRetrieval: retrieved.partial,
    evidence: evidenceView(assessment),
  };
}

function generationHttpError(error: unknown, documentId: string): HttpError {
  if (error instanceof HttpError) return error;
  const classified = error instanceof GenerationError ? error : new GenerationError("transient");
  logger.warn({ documentId, ...generationFailureFields(classified) }, "Answer generation failed");
  const provider = {
    status: classified.diagnostics.status,
    code: classified.diagnostics.providerCode,
  };
  if (classified.category === "missing_key") return new HttpError(503, classified.message, [], provider);
  if (classified.category === "auth") return new HttpError(503, classified.message, [], provider);
  if (classified.category === "rate_limit" || classified.category === "resource_exhausted") {
    return new HttpError(429, classified.message, [], provider);
  }
  if (classified.category === "timeout") return new HttpError(504, classified.message, [], provider);
  if (classified.category === "safety" || classified.category === "malformed" || classified.category === "empty") {
    return new HttpError(502, classified.message, [], provider);
  }
  return new HttpError(502, "The answer could not be generated.", [], provider);
}
