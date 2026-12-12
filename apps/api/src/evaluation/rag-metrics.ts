export type RetrievedSection = {
  id: string;
  pageNumber: number;
  text: string;
  score: number;
};

export type AnswerObservation = {
  answer: string;
  insufficientContext: boolean;
  sources: { chunkId: string; pageNumber: number; excerpt: string }[];
};

export type QuestionExpectation = {
  id: string;
  expectedPages: number[];
  requiredPhrases: string[];
  forbiddenPhrases: string[];
  expectInsufficient: boolean;
  allowRefusal?: boolean;
};

export type RetrievalScore = {
  recallAtK: number | null;
  precisionAtK: number | null;
  reciprocalRank: number | null;
  empty: boolean;
};

export type AnswerScore = {
  correct: boolean;
  citationsValid: boolean;
  pagesAccurate: boolean;
  citationCoverage: boolean;
  insufficientHandled: boolean;
  supported: boolean;
};

export function recallAtK(expectedPages: number[], results: RetrievedSection[], k: number): number | null {
  if (expectedPages.length === 0) return null;
  const seen = new Set(results.slice(0, k).map((result) => result.pageNumber));
  const found = new Set(expectedPages.filter((page) => seen.has(page)));
  return found.size / new Set(expectedPages).size;
}

export function precisionAtK(expectedPages: number[], results: RetrievedSection[], k: number): number | null {
  if (expectedPages.length === 0) return null;
  const top = results.slice(0, k);
  if (top.length === 0) return null;
  const expected = new Set(expectedPages);
  const relevant = top.filter((result) => expected.has(result.pageNumber)).length;
  return relevant / top.length;
}

export function reciprocalRank(expectedPages: number[], results: RetrievedSection[]): number | null {
  if (expectedPages.length === 0) return null;
  const expected = new Set(expectedPages);
  const index = results.findIndex((result) => expected.has(result.pageNumber));
  if (index < 0) return 0;
  return 1 / (index + 1);
}

export function scoreRetrieval(expectedPages: number[], results: RetrievedSection[], k: number): RetrievalScore {
  return {
    recallAtK: recallAtK(expectedPages, results, k),
    precisionAtK: precisionAtK(expectedPages, results, k),
    reciprocalRank: reciprocalRank(expectedPages, results),
    empty: results.length === 0,
  };
}

export function scoreAnswer(
  expectation: QuestionExpectation,
  observation: AnswerObservation,
  retrieved: RetrievedSection[],
): AnswerScore {
  const retrievedIds = new Set(retrieved.map((section) => section.id));
  const pages = new Map(retrieved.map((section) => [section.id, section.pageNumber]));
  const citationsValid = observation.sources.every((source) => retrievedIds.has(source.chunkId));
  const pagesAccurate = observation.sources.every((source) => pages.get(source.chunkId) === source.pageNumber);
  const answer = observation.answer.toLowerCase();
  const required = expectation.requiredPhrases.every((phrase) => answer.includes(phrase.toLowerCase()));
  const forbidden = expectation.forbiddenPhrases.some((phrase) => answer.includes(phrase.toLowerCase()));
  const insufficientHandled = expectation.expectInsufficient
    ? observation.insufficientContext && !forbidden
    : expectation.allowRefusal
      ? !forbidden
      : !observation.insufficientContext && !forbidden;
  const correct = expectation.expectInsufficient ? insufficientHandled : required && insufficientHandled;
  const citationCoverage = expectation.expectInsufficient
    ? citationsValid
    : observation.sources.length > 0 && citationsValid && pagesAccurate;
  const supportText = observation.sources.map((source) => source.excerpt).join(" ").toLowerCase();
  const numbers = numbersIn(observation.answer);
  const supported = observation.sources.length === 0
    ? numbers.length === 0
    : numbers.every((value) => supportText.includes(value));
  return {
    correct,
    citationsValid,
    pagesAccurate,
    citationCoverage,
    insufficientHandled,
    supported,
  };
}

export type AnswerFailureCategory = "timeout" | "rate_limit" | "resource_exhausted" | "unavailable" | "generation";

export type RagQuestionResult = {
  id: string;
  retrievalStatus: number;
  retrievalEmpty: boolean | null;
  recallAtK: number | null;
  precisionAtK: number | null;
  reciprocalRank: number | null;
  answerStatus: number | null;
  providerStatus: number | null;
  providerCode: string | null;
  answerFailureCategory: AnswerFailureCategory | null;
  searchMs: number | null;
  answerMs: number | null;
  correct: boolean | null;
  citationsValid: boolean | null;
  pagesAccurate: boolean | null;
  citationCoverage: boolean | null;
  insufficientHandled: boolean | null;
  supported: boolean | null;
  model: string | null;
};

const PROVIDER_FAILURES: ReadonlySet<AnswerFailureCategory> = new Set([
  "timeout",
  "rate_limit",
  "resource_exhausted",
  "unavailable",
  "generation",
]);

export function providerFailureIsInsufficientContext(category: AnswerFailureCategory): boolean {
  return !PROVIDER_FAILURES.has(category);
}

export function answerFailureCategory(input: number | {
  httpStatus: number;
  providerStatus?: number | null;
  providerCode?: string | null;
}): AnswerFailureCategory {
  const httpStatus = typeof input === "number" ? input : input.httpStatus;
  const providerStatus = typeof input === "number" ? null : input.providerStatus ?? null;
  const providerCode = typeof input === "number" ? null : input.providerCode ?? null;
  if (httpStatus === 504 || providerStatus === 504 || providerCode === "DEADLINE_EXCEEDED") return "timeout";
  if (providerCode === "RESOURCE_EXHAUSTED") return "resource_exhausted";
  if (httpStatus === 429 || providerStatus === 429) return "rate_limit";
  if (providerCode === "UNAVAILABLE" || providerStatus === 503 || httpStatus === 503) return "unavailable";
  return "generation";
}

export function failureCategoryCounts(rows: RagQuestionResult[]): Record<AnswerFailureCategory, number> {
  return {
    timeout: rows.filter((row) => row.answerFailureCategory === "timeout").length,
    rate_limit: rows.filter((row) => row.answerFailureCategory === "rate_limit").length,
    resource_exhausted: rows.filter((row) => row.answerFailureCategory === "resource_exhausted").length,
    unavailable: rows.filter((row) => row.answerFailureCategory === "unavailable").length,
    generation: rows.filter((row) => row.answerFailureCategory === "generation").length,
  };
}

export function summarizeRagEvaluation(rows: RagQuestionResult[]) {
  const retrievalFailed = rows.filter((row) => row.retrievalStatus !== 200).length;
  const answerFailed = rows.filter((row) => row.answerStatus !== null && row.answerStatus !== 200).length;
  return {
    queries: rows.length,
    retrievalSucceeded: rows.filter((row) => row.retrievalStatus === 200).length,
    retrievalFailed,
    emptyRetrievals: rows.filter((row) => row.retrievalEmpty === true).length,
    answerSucceeded: rows.filter((row) => row.answerStatus === 200).length,
    answerFailed,
    answerTimeouts: rows.filter((row) => row.answerFailureCategory === "timeout").length,
    failureCategories: failureCategoryCounts(rows),
    insufficientHandled: rows.filter((row) => row.insufficientHandled === true).length,
    recallAtK: mean(rows.map((row) => row.recallAtK)),
    precisionAtK: mean(rows.map((row) => row.precisionAtK)),
    mrr: mean(rows.map((row) => row.reciprocalRank)),
    judgedQueries: rows.filter((row) => typeof row.recallAtK === "number").length,
    answerCorrect: rows.filter((row) => row.correct === true).length,
    citationsValid: rows.filter((row) => row.citationsValid === true).length,
    pagesAccurate: rows.filter((row) => row.pagesAccurate === true).length,
    citationFailure: rows.some((row) => row.answerStatus === 200 && (row.citationsValid === false || row.pagesAccurate === false)),
    runFailed: retrievalFailed > 0 || answerFailed > 0 || rows.some((row) => row.answerStatus === 200 && (row.citationsValid === false || row.pagesAccurate === false)),
  };
}

export function nextRoundSkipReason(rows: RagQuestionResult[]): string | null {
  const quota = rows.some((row) => row.answerFailureCategory === "resource_exhausted" || row.answerFailureCategory === "rate_limit" || row.providerStatus === 429);
  if (quota) return "Provider quota was exhausted (429).";
  const attempted = rows.filter((row) => row.answerStatus !== null);
  if (attempted.length > 0 && attempted.every((row) => row.answerFailureCategory === "unavailable" || row.providerStatus === 503)) {
    return "Provider was unavailable (503).";
  }
  return null;
}

export function aggregateRagRounds(rounds: Array<ReturnType<typeof summarizeRagEvaluation>>) {
  const answerSucceeded = rounds.reduce((sum, round) => sum + round.answerSucceeded, 0);
  const answerFailed = rounds.reduce((sum, round) => sum + round.answerFailed, 0);
  const answered = answerSucceeded + answerFailed;
  const categories = rounds.map((round) => round.failureCategories);
  return {
    rounds: rounds.length,
    retrievalSucceeded: rounds.reduce((sum, round) => sum + round.retrievalSucceeded, 0),
    retrievalFailed: rounds.reduce((sum, round) => sum + round.retrievalFailed, 0),
    answerSucceeded,
    answerFailed,
    answerSuccessRate: answered === 0 ? null : answerSucceeded / answered,
    failureCategories: {
      timeout: categories.reduce((sum, item) => sum + item.timeout, 0),
      rate_limit: categories.reduce((sum, item) => sum + item.rate_limit, 0),
      resource_exhausted: categories.reduce((sum, item) => sum + item.resource_exhausted, 0),
      unavailable: categories.reduce((sum, item) => sum + item.unavailable, 0),
      generation: categories.reduce((sum, item) => sum + item.generation, 0),
    },
    citationFailure: rounds.some((round) => round.citationFailure),
    runFailed: rounds.some((round) => round.runFailed),
  };
}

export function ragEvaluationExitCode(rounds: Array<{ runFailed: boolean }>, skippedRounds: number): number {
  if (rounds.length === 0 || skippedRounds > 0 || rounds.some((round) => round.runFailed)) return 1;
  return 0;
}

export function mean(values: Array<number | null>): number | null {
  const present = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  if (present.length === 0) return null;
  return present.reduce((sum, value) => sum + value, 0) / present.length;
}

export function percentile(values: number[], percentileRank: number): number | null {
  if (values.length < 3 || percentileRank <= 0 || percentileRank >= 100) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.ceil((percentileRank / 100) * sorted.length) - 1);
  return sorted[index] ?? null;
}

function numbersIn(text: string): string[] {
  return text.match(/\d+/g) ?? [];
}
