import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { numbersSupported } from "../src/modules/conversations/conversation.context";
import { assessLabeledEvidence } from "../src/evaluation/evidence-eval";
import { assessEvidence } from "../src/modules/qa/evidence";
import type { EvidenceChunk, EvidenceStrategy } from "../src/modules/qa/evidence.types";
import { answerDocumentQuestion, type QaDeps } from "../src/modules/qa/qa.service";
import type { RetrievalHit } from "../src/modules/retrieval/retrieval.types";
import { INSUFFICIENT_ANSWER } from "../src/services/generation/generation.types";
import { NORTHSTAR_PAGES, NORTHSTAR_QUESTIONS, NORTHSTAR_QUESTION_TEXT } from "./fixtures/northstar-policy";

const documentId = "a".repeat(24);
const ownerId = "b".repeat(24);
const otherDocumentId = "c".repeat(24);

describe("evidence policy", () => {
  it("accepts a directly supported question", () => {
    const assessment = assessEvidence(input("What is the daily meal limit?", [chunk("meal", "Daily meal claims are limited to 45 dollars.", 0.9)]));
    assert.equal(assessment.decision, "sufficient");
    assert.equal(assessment.assessmentMetadata.generationPermitted, true);
    assert.deepEqual(assessment.eligibleChunks.map((item) => item.id), ["meal"]);
  });

  it("rejects an unsupported question", () => {
    const assessment = assessEvidence(input("What is the capital of France?", [chunk("p1", "Daily meal claims are limited to 45 dollars.", 0.9)]));
    assert.equal(assessment.decision, "insufficient");
    assert.equal(assessment.assessmentMetadata.generationPermitted, false);
    assert.equal(assessment.eligibleChunks.length, 0);
  });

  it("rejects high semantic similarity when the text does not address the question", () => {
    const assessment = assessEvidence(input("What is the pet travel allowance?", [chunk("p1", "Daily meal claims are limited to 45 dollars.", 0.93)], "semantic"));
    assert.equal(assessment.decision, "insufficient");
    assert.equal(assessment.reason, "unrelated_to_question");
    assert.equal(assessment.rejectedChunks[0]?.rejection, "unrelated_to_question");
  });

  it("accepts hybrid evidence with a low reciprocal-rank score", () => {
    const assessment = assessEvidence(input(
      "What is the daily meal limit?",
      [chunk("meal", "Daily meal claims are limited to 45 dollars.", 0.016, { semanticRank: 1, keywordRank: 1 })],
      "hybrid",
    ));
    assert.equal(assessment.decision, "sufficient");
    assert.equal(assessment.assessmentMetadata.semanticThreshold, null);
    assert.equal(assessment.eligibleChunks[0]?.id, "meal");
  });

  it("requires every part of a multi-part question", () => {
    const covered = assessEvidence(input("What is the daily meal limit and the nightly lodging limit?", [
      chunk("meal", "Daily meal claims are limited to 45 dollars.", 0.9, { pageNumber: 1 }),
      chunk("lodging", "Standard lodging is limited to 180 dollars per night.", 0.88, { pageNumber: 2 }),
    ]));
    assert.equal(covered.decision, "sufficient");
    assert.equal(covered.evidenceCoverage.parts, 2);
    assert.equal(covered.evidenceCoverage.coveredParts, 2);
    assert.deepEqual(covered.eligibleChunks.map((item) => item.pageNumber).sort(), [1, 2]);
    const partial = assessEvidence(input("What is the daily meal limit and the nightly lodging limit?", [
      chunk("meal", "Daily meal claims are limited to 45 dollars.", 0.9),
    ]));
    assert.equal(partial.decision, "clarification_required");
    assert.match(partial.clarificationQuestion ?? "", /lodging/i);
  });

  it("asks for clarification when an amount or unit is missing", () => {
    const amount = assessEvidence(input("What is the daily meal limit?", [chunk("meal", "Daily meal claims are limited for staff.", 0.9)]));
    assert.equal(amount.decision, "clarification_required");
    assert.equal(amount.reason, "missing_amount");
    const unit = assessEvidence(input("What is the daily meal limit?", [chunk("meal", "Daily meal claims are limited to 45.", 0.9)]));
    assert.equal(unit.decision, "clarification_required");
    assert.equal(unit.reason, "missing_unit");
  });

  it("asks for clarification when a date or condition is missing", () => {
    const date = assessEvidence(input("When must conference travel be booked?", [chunk("travel", "Conference travel must be booked in advance.", 0.9)]));
    assert.equal(date.decision, "clarification_required");
    assert.equal(date.reason, "missing_date");
    const condition = assessEvidence(input("What approval is needed for a client dinner?", [chunk("dinner", "Client dinners may be claimed up to 80 dollars.", 0.9)]));
    assert.equal(condition.decision, "clarification_required");
    assert.equal(condition.reason, "missing_condition");
    const present = assessEvidence(input("What approval is needed for a client dinner?", [chunk("dinner", "Client dinners may be claimed up to 80 dollars with prior approval.", 0.9)]));
    assert.equal(present.decision, "sufficient");
  });

  it("reports conflicting amounts without choosing one", () => {
    const assessment = assessEvidence(input("What is the daily meal limit?", [
      chunk("low", "Daily meal claims are limited to 45 dollars.", 0.9, { pageNumber: 1 }),
      chunk("high", "Daily meal claims are limited to 90 dollars.", 0.86, { pageNumber: 2 }),
    ]));
    assert.equal(assessment.decision, "conflicting");
    assert.equal(assessment.assessmentMetadata.generationPermitted, false);
    assert.equal(assessment.conflicts.length, 1);
    assert.deepEqual(assessment.conflicts[0]?.chunkIds, ["high", "low"]);
    assert.equal(assessment.eligibleChunks.length, 2);
  });

  it("treats empty retrieval as insufficient", () => {
    const assessment = assessEvidence(input("What is the daily meal limit?", []));
    assert.equal(assessment.decision, "insufficient");
    assert.equal(assessment.reason, "empty_retrieval");
  });

  it("uses a semantic threshold and does not apply it to hybrid scores", () => {
    const text = "Daily meal claims are limited to 45 dollars.";
    const semantic = assessEvidence(input("What is the daily meal limit?", [chunk("meal", text, 0.2)], "semantic"));
    const hybrid = assessEvidence(input("What is the daily meal limit?", [chunk("meal", text, 0.2, { keywordRank: 1 })], "hybrid"));
    assert.equal(semantic.decision, "insufficient");
    assert.equal(semantic.rejectedChunks[0]?.rejection, "below_semantic_threshold");
    assert.equal(semantic.assessmentMetadata.semanticThreshold, 0.5);
    assert.equal(hybrid.decision, "sufficient");
    assert.equal(hybrid.assessmentMetadata.semanticThreshold, null);
  });

  it("rejects a chunk from another document", () => {
    const assessment = assessEvidence(input("What is the daily meal limit?", [
      chunk("foreign", "Daily meal claims are limited to 45 dollars.", 0.95, { documentId: otherDocumentId }),
      chunk("owned", "Mileage is reimbursed at 67 cents per mile.", 0.9),
    ]));
    assert.equal(assessment.rejectedChunks.find((item) => item.id === "foreign")?.rejection, "wrong_document");
    assert.equal(assessment.eligibleChunks.some((item) => item.id === "foreign"), false);
    assert.equal(assessment.decision, "insufficient");
  });
});

describe("evidence assessment before generation", () => {
  it("does not call Gemini when evidence is insufficient", async () => {
    const library = harness();
    library.hits = [chunk("meal", "Daily meal claims are limited to 45 dollars.", 0.93)];
    const result = await answerDocumentQuestion(library.ask("What is the capital of France?"), library.deps());
    assert.equal(result.evidence.decision, "insufficient");
    assert.equal(result.insufficientContext, true);
    assert.equal(result.answer, INSUFFICIENT_ANSWER);
    assert.equal(result.sources.length, 0);
    assert.equal(library.generations, 0);
  });

  it("does not call Gemini when clarification is required", async () => {
    const library = harness();
    library.hits = [chunk("meal", "Daily meal claims are limited for staff.", 0.9)];
    const result = await answerDocumentQuestion(library.ask("What is the daily meal limit?"), library.deps());
    assert.equal(result.evidence.decision, "clarification_required");
    assert.equal(result.clarification, true);
    assert.equal(result.insufficientContext, false);
    assert.match(result.answer, /\?$/);
    assert.equal(library.generations, 0);
  });

  it("does not call Gemini for conflicting evidence and cites both sections", async () => {
    const library = harness();
    library.hits = [
      chunk("low", "Daily meal claims are limited to 45 dollars.", 0.9, { pageNumber: 1 }),
      chunk("high", "Daily meal claims are limited to 90 dollars.", 0.88, { pageNumber: 2 }),
    ];
    const result = await answerDocumentQuestion(library.ask("What is the daily meal limit?"), library.deps());
    assert.equal(result.evidence.decision, "conflicting");
    assert.equal(library.generations, 0);
    assert.match(result.answer, /do not agree/i);
    assert.equal(/\d/.test(result.answer), false);
    assert.deepEqual(result.sources.map((source) => source.chunkId).sort(), ["high", "low"]);
    assert.equal(result.sources.every((source) => source.excerpt.length > 0), true);
  });

  it("passes only eligible evidence to Gemini and keeps citations", async () => {
    const library = harness();
    library.hits = [
      chunk("meal", "Daily meal claims are limited to 45 dollars.", 0.91, { pageNumber: 1 }),
      chunk("foreign", "Daily meal claims are limited to 45 dollars.", 0.99, { documentId: otherDocumentId, pageNumber: 9 }),
    ];
    const result = await answerDocumentQuestion(library.ask("What is the daily meal limit?"), library.deps());
    assert.equal(result.evidence.decision, "sufficient");
    assert.equal(library.generations, 1);
    assert.deepEqual(library.generatedSources.map((source) => source.chunkId), ["meal"]);
    assert.equal(result.sources[0]?.chunkId, "meal");
    assert.equal(result.sources[0]?.pageNumber, 1);
    assert.equal(result.answer, "The daily meal limit is 45 dollars.");
  });

  it("keeps numeric grounding for amounts that are not in the evidence", () => {
    assert.equal(numbersSupported("The limit is 999 dollars.", "Daily meal claims are limited to 45 dollars."), false);
    assert.equal(numbersSupported("The daily meal limit is 45 dollars.", "Daily meal claims are limited to 45 dollars."), true);
  });
});

describe("Northstar evidence assessment", () => {
  for (const strategy of ["semantic", "hybrid"] as const) {
    it(`assesses every Northstar question for ${strategy} retrieval without generation`, () => {
      const rows = assessLabeledEvidence({
        strategy,
        documentId: "northstar-fixture",
        ownerId: "fixture-owner",
        semanticMinScore: 0.5,
        pages: [...NORTHSTAR_PAGES],
        questions: NORTHSTAR_QUESTIONS.map((question) => ({
          id: question.id,
          question: NORTHSTAR_QUESTION_TEXT[question.id] ?? "",
          expectedPages: question.expectedPages,
        })),
      });
      assert.equal(rows.length, NORTHSTAR_QUESTIONS.length);
      for (const row of rows) {
        const expectation = NORTHSTAR_QUESTIONS.find((question) => question.id === row.id);
        assert.ok(expectation);
        assert.equal(row.strategy, strategy);
        if (expectation.expectedPages.length === 0) {
          assert.notEqual(row.decision, "sufficient");
          assert.equal(row.generationPermitted, false);
          continue;
        }
        assert.equal(row.decision, "sufficient", `${row.id} ${row.reason}`);
        assert.equal(row.generationPermitted, true);
        for (const page of expectation.expectedPages) {
          assert.equal(row.eligiblePages.includes(page), true, `${row.id} missing page ${page}`);
        }
      }
    });
  }
});

function input(question: string, chunks: EvidenceChunk[], strategy: EvidenceStrategy = "semantic") {
  return {
    question,
    strategy,
    chunks,
    documentId,
    ownerId,
    semanticMinScore: 0.5,
  };
}

function chunk(
  id: string,
  text: string,
  score: number,
  extra: Partial<EvidenceChunk> = {},
): EvidenceChunk {
  return {
    id,
    documentId,
    pageNumber: 1,
    chunkIndex: 0,
    text,
    tokenCount: 12,
    score,
    ...extra,
  };
}

function harness() {
  const state = {
    hits: [] as RetrievalHit[],
    generations: 0,
    generatedSources: [] as { chunkId: string; documentId: string; pageNumber: number }[],
    ask(question: string) {
      return { ownerId, documentId, question };
    },
    deps(): QaDeps {
      return {
        retrieval: {
          documents: { async findOwned(userId, id) { return userId === ownerId && id === documentId ? document() : null; } },
          readiness: { async countEmbedded() { return 1; } },
          provider: {
            model: "gemini-embedding-001",
            dimensions: 768,
            assertConfigured() {},
            async embed() { return [Array.from({ length: 768 }, () => 0.1)]; },
          },
          vectors: { async search() { return state.hits; } },
          maxRetries: 0,
          defaultLimit: 4,
          maxLimit: 8,
          numCandidates: 20,
          indexName: "documentChunks_vector",
        },
        generator: {
          model: "gemini-3.5-flash",
          assertConfigured() {},
          async generate(request) {
            state.generations += 1;
            state.generatedSources = request.sources.map((source) => ({
              chunkId: source.chunkId,
              documentId: source.documentId,
              pageNumber: source.pageNumber,
            }));
            return {
              answer: "The daily meal limit is 45 dollars.",
              insufficientContext: false,
              citationIds: request.sources.map((source) => source.chunkId),
              model: "gemini-3.5-flash",
              usage: null,
            };
          },
        },
        maxChunks: 4,
        minScore: 0.5,
        maxContextChars: 4000,
        maxQuestionChars: 2000,
        excerptChars: 120,
        numCandidates: 20,
        temperature: 0,
        maxOutputTokens: 256,
      };
    },
  };
  return state;
}

function document() {
  return {
    id: documentId,
    ownerId,
    originalName: "policy.pdf",
    storedName: "policy.pdf",
    mimeType: "application/pdf",
    size: 10,
    storageKey: "d".repeat(24),
    storageProvider: "gridfs" as const,
    status: "ready" as const,
    pageCount: 2,
    processing: null,
    chunking: {
      status: "ready" as const,
      chunkCount: 1,
      totalTokens: 12,
      pagesChunked: 1,
      pagesSkipped: 0,
      chunkingVersion: "1",
      encoding: "cl100k_base",
      targetTokens: 800,
      overlapTokens: 120,
      message: null,
    },
    embedding: {
      status: "ready" as const,
      totalChunks: 1,
      embeddedChunks: 1,
      failedChunks: 0,
      pendingChunks: 0,
      model: "gemini-embedding-001",
      dimensions: 768,
      embeddingVersion: "1",
      embeddedAt: null,
      message: null,
    },
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}
