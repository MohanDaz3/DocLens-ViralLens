import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  aggregateRagRounds,
  answerFailureCategory,
  mean,
  nextRoundSkipReason,
  percentile,
  providerFailureIsInsufficientContext,
  ragEvaluationExitCode,
  scoreAnswer,
  scoreRetrieval,
  summarizeRagEvaluation,
  type RagQuestionResult,
} from "../src/evaluation/rag-metrics";
import { NORTHSTAR_QUESTIONS } from "./fixtures/northstar-policy";

describe("retrieval and answer metrics", () => {
  it("scores recall, precision, and reciprocal rank from the fixture pages", () => {
    const meal = NORTHSTAR_QUESTIONS.find((question) => question.id === "meal-limit");
    assert.ok(meal);
    const scored = scoreRetrieval(meal.expectedPages, [
      { id: "a", pageNumber: 3, text: "Mileage is reimbursed at 67 cents per mile.", score: 0.4 },
      { id: "b", pageNumber: 1, text: "Daily meal claims are limited to 45 dollars.", score: 0.9 },
    ], 4);
    assert.equal(scored.recallAtK, 1);
    assert.equal(scored.precisionAtK, 0.5);
    assert.equal(scored.reciprocalRank, 0.5);
    const absent = scoreRetrieval([], [], 4);
    assert.equal(absent.recallAtK, null);
    assert.equal(absent.empty, true);
  });

  it("accepts a cited fact and rejects an uncited number", () => {
    const meal = NORTHSTAR_QUESTIONS.find((question) => question.id === "meal-limit");
    assert.ok(meal);
    const retrieved = [{ id: "b", pageNumber: 1, text: "Daily meal claims are limited to 45 dollars.", score: 0.9 }];
    const good = scoreAnswer(meal, {
      answer: "The daily limit is 45 dollars.",
      insufficientContext: false,
      sources: [{ chunkId: "b", pageNumber: 1, excerpt: "Daily meal claims are limited to 45 dollars." }],
    }, retrieved);
    assert.equal(good.correct, true);
    assert.equal(good.citationsValid, true);
    assert.equal(good.pagesAccurate, true);
    assert.equal(good.supported, true);
    const badPage = scoreAnswer(meal, {
      answer: "The daily limit is 45 dollars.",
      insufficientContext: false,
      sources: [{ chunkId: "b", pageNumber: 9, excerpt: "Daily meal claims are limited to 45 dollars." }],
    }, retrieved);
    assert.equal(badPage.pagesAccurate, false);
    const invented = scoreAnswer(meal, {
      answer: "The daily limit is 45 dollars and the bonus is 12 dollars.",
      insufficientContext: false,
      sources: [{ chunkId: "b", pageNumber: 1, excerpt: "Daily meal claims are limited to 45 dollars." }],
    }, retrieved);
    assert.equal(invented.supported, false);
  });

  it("requires a refusal when the fixture says the answer is absent", () => {
    const absent = NORTHSTAR_QUESTIONS.find((question) => question.id === "pet-allowance");
    assert.ok(absent);
    const refused = scoreAnswer(absent, {
      answer: "The document does not provide enough information to answer that.",
      insufficientContext: true,
      sources: [],
    }, []);
    assert.equal(refused.insufficientHandled, true);
    assert.equal(refused.correct, true);
    const invented = scoreAnswer(absent, {
      answer: "The pet allowance is 40 dollars.",
      insufficientContext: false,
      sources: [],
    }, []);
    assert.equal(invented.correct, false);
    assert.equal(invented.supported, false);
  });

  it("reports averages only from measured numbers", () => {
    assert.equal(mean([1, null, 3]), 2);
    assert.equal(mean([null]), null);
    assert.equal(percentile([10, 30], 50), null);
    assert.equal(percentile([10, 20, 30, 40], 50), 20);
  });

  it("keeps retrieval scores when answer generation times out", () => {
    const timedOut = questionResult({
      id: "meal-limit",
      retrievalStatus: 200,
      retrievalEmpty: false,
      recallAtK: 1,
      precisionAtK: 0.5,
      reciprocalRank: 1,
      answerStatus: 504,
      answerFailureCategory: answerFailureCategory(504),
      answerMs: 30012,
    });
    const unjudged = questionResult({
      id: "pet-allowance",
      retrievalStatus: 200,
      retrievalEmpty: false,
      answerStatus: 200,
      correct: true,
      citationsValid: true,
      pagesAccurate: true,
      insufficientHandled: true,
    });
    const summary = summarizeRagEvaluation([timedOut, unjudged]);
    assert.equal(summary.retrievalSucceeded, 2);
    assert.equal(summary.retrievalFailed, 0);
    assert.equal(summary.emptyRetrievals, 0);
    assert.equal(summary.answerSucceeded, 1);
    assert.equal(summary.answerFailed, 1);
    assert.equal(summary.answerTimeouts, 1);
    assert.equal(timedOut.answerFailureCategory, "timeout");
    assert.equal(summary.recallAtK, 1);
    assert.equal(summary.precisionAtK, 0.5);
    assert.equal(summary.judgedQueries, 1);
    assert.equal(summary.runFailed, true);
    const noJudgments = summarizeRagEvaluation([unjudged]);
    assert.equal(noJudgments.recallAtK, null);
    assert.equal(noJudgments.precisionAtK, null);
    assert.equal(noJudgments.mrr, null);
    assert.equal(noJudgments.judgedQueries, 0);
    assert.equal(summary.retrievalFailed, 0);
    assert.equal(summary.failureCategories.timeout, 1);
    assert.equal(providerFailureIsInsufficientContext("timeout"), false);
    assert.equal(providerFailureIsInsufficientContext("resource_exhausted"), false);
    assert.equal(providerFailureIsInsufficientContext("unavailable"), false);
  });

  it("separates provider failures from retrieval and from insufficient context", () => {
    const quota = questionResult({
      id: "capital-of-france",
      answerStatus: 429,
      providerStatus: 429,
      providerCode: "RESOURCE_EXHAUSTED",
      answerFailureCategory: answerFailureCategory({ httpStatus: 429, providerStatus: 429, providerCode: "RESOURCE_EXHAUSTED" }),
      answerMs: 640,
    });
    const unavailable = questionResult({
      id: "meal-limit",
      answerStatus: 502,
      providerStatus: 503,
      providerCode: "UNAVAILABLE",
      answerFailureCategory: answerFailureCategory({ httpStatus: 502, providerStatus: 503, providerCode: "UNAVAILABLE" }),
      answerMs: 1100,
    });
    const deadline = questionResult({
      id: "conference-deadline",
      answerStatus: 504,
      providerStatus: 504,
      providerCode: "DEADLINE_EXCEEDED",
      answerFailureCategory: answerFailureCategory({ httpStatus: 504, providerStatus: 504, providerCode: "DEADLINE_EXCEEDED" }),
      recallAtK: 1,
      precisionAtK: 0.25,
      reciprocalRank: 1,
      answerMs: 30000,
    });
    assert.equal(quota.answerFailureCategory, "resource_exhausted");
    assert.equal(unavailable.answerFailureCategory, "unavailable");
    assert.equal(deadline.answerFailureCategory, "timeout");
    const summary = summarizeRagEvaluation([quota, unavailable, deadline]);
    assert.equal(summary.retrievalFailed, 0);
    assert.equal(summary.answerFailed, 3);
    assert.equal(summary.insufficientHandled, 0);
    assert.equal(summary.answerCorrect, 0);
    assert.equal(summary.runFailed, true);
    assert.equal(nextRoundSkipReason([quota]), "Provider quota was exhausted (429).");
    assert.equal(nextRoundSkipReason([unavailable]), "Provider was unavailable (503).");
    assert.equal(nextRoundSkipReason([deadline]), null);
    const passed = summarizeRagEvaluation([questionResult({
      id: "mileage-rate",
      answerStatus: 200,
      correct: true,
      citationsValid: true,
      pagesAccurate: true,
      recallAtK: 1,
      precisionAtK: 1,
      reciprocalRank: 1,
    })]);
    const aggregate = aggregateRagRounds([summary, passed]);
    assert.equal(aggregate.answerSucceeded, 1);
    assert.equal(aggregate.answerFailed, 3);
    assert.equal(aggregate.answerSuccessRate, 0.25);
    assert.equal(aggregate.failureCategories.timeout, 1);
    assert.equal(aggregate.failureCategories.resource_exhausted, 1);
    assert.equal(aggregate.failureCategories.unavailable, 1);
    assert.equal(aggregate.retrievalFailed, 0);
    assert.equal(ragEvaluationExitCode([passed], 0), 0);
    assert.equal(ragEvaluationExitCode([summary], 0), 1);
    assert.equal(ragEvaluationExitCode([passed], 2), 1);
    const badPage = summarizeRagEvaluation([questionResult({
      id: "meal-limit",
      answerStatus: 200,
      correct: true,
      citationsValid: true,
      pagesAccurate: false,
      recallAtK: 1,
    })]);
    assert.equal(badPage.citationFailure, true);
    assert.equal(ragEvaluationExitCode([badPage], 0), 1);
  });

  it("keeps the live suite out of the ordinary test command", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: { test: string } };
    assert.equal(pkg.scripts.test.includes("live"), false);
    assert.match(pkg.scripts.test, /test\/\*\*\/\*\.test\.ts/);
  });
});

function questionResult(overrides: Partial<RagQuestionResult> & Pick<RagQuestionResult, "id">): RagQuestionResult {
  return {
    retrievalStatus: 200,
    retrievalEmpty: false,
    recallAtK: null,
    precisionAtK: null,
    reciprocalRank: null,
    answerStatus: null,
    providerStatus: null,
    providerCode: null,
    answerFailureCategory: null,
    searchMs: 100,
    answerMs: null,
    correct: null,
    citationsValid: null,
    pagesAccurate: null,
    citationCoverage: null,
    insufficientHandled: null,
    supported: null,
    model: null,
    ...overrides,
  };
}
