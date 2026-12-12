import { mean, percentile } from "./rag-metrics";
import { INSUFFICIENT_ANSWER } from "../services/generation/generation.types";

export type ExpectedClaim = {
  id: string;
  text: string;
  pageNumber: number;
  requiredPhrases: string[];
  numbers: string[];
  units: string[];
  conditions: string[];
};

export type AnswerEvalCase = {
  id: string;
  question: string;
  expectedPages: number[];
  expectAbstention: boolean;
  allowAbstention: boolean;
  forbiddenPhrases: string[];
  claims: ExpectedClaim[];
};

export type CitedExcerpt = {
  pageNumber: number;
  excerpt: string;
};

export type SourcePage = {
  pageNumber: number;
  text: string;
};

export type AnswerObservation = {
  answer: string;
  insufficientContext: boolean;
  citations: CitedExcerpt[];
  geminiCalled: boolean;
  evidenceDecision: string;
};

export type ClaimSupport = "fully_supported" | "partially_supported" | "unsupported" | "contradicted";

export type ClaimEvaluation = {
  id: string;
  text: string;
  citationPage: number | null;
  sourcePage: number;
  support: ClaimSupport;
  pageSupportsClaim: boolean;
  citationPageCorrect: boolean;
};

export type AnswerQualityScore = {
  id: string;
  overall: "correct" | "partial" | "incorrect" | "abstained" | "provider_error";
  factual: boolean;
  complete: boolean;
  faithful: boolean;
  numericGrounded: boolean;
  citationPrecision: number | null;
  citationRecall: number | null;
  unsupportedClaims: number;
  claims: ClaimEvaluation[];
  abstentionValid: boolean | null;
};

export type ProviderKind = "quota" | "timeout" | "malformed" | "other";

export function classifyProviderFailure(statusCode: number, providerCode: string | null): ProviderKind {
  if (statusCode === 429 || providerCode === "RESOURCE_EXHAUSTED") return "quota";
  if (statusCode === 504 || providerCode === "DEADLINE_EXCEEDED") return "timeout";
  if (statusCode === 502) return "malformed";
  return "other";
}

export function stopsEvaluation(kind: ProviderKind): boolean {
  return kind === "quota";
}

export type ScoredRecord = {
  id: string;
  status: "scored";
  score: AnswerQualityScore;
};

export function remainingQuestionIds(ids: string[], saved: ScoredRecord[]): string[] {
  const done = new Set(saved.filter((row) => row.status === "scored").map((row) => row.id));
  return ids.filter((id) => !done.has(id));
}

export function keepSuccessfulRecords(previous: ScoredRecord[], incoming: ScoredRecord | null): ScoredRecord[] {
  if (!incoming || incoming.status !== "scored") return previous;
  const rest = previous.filter((row) => row.id !== incoming.id);
  return [...rest, incoming];
}

export function evaluateAnswerQuality(
  item: AnswerEvalCase,
  observation: AnswerObservation,
  pages: SourcePage[],
): AnswerQualityScore {
  const abstained = observation.insufficientContext || observation.answer.trim() === INSUFFICIENT_ANSWER;
  const forbidden = item.forbiddenPhrases.some((phrase) => includes(observation.answer, phrase));
  if (item.expectAbstention) {
    const valid = abstained && !forbidden && !observation.geminiCalled && observation.evidenceDecision !== "sufficient";
    return {
      id: item.id,
      overall: valid ? "abstained" : "incorrect",
      factual: false,
      complete: false,
      faithful: !forbidden,
      numericGrounded: numbersIn(observation.answer).length === 0,
      citationPrecision: null,
      citationRecall: null,
      unsupportedClaims: forbidden ? 1 : 0,
      claims: [],
      abstentionValid: valid,
    };
  }

  if (abstained && item.allowAbstention && !forbidden && !observation.geminiCalled) {
    return {
      id: item.id,
      overall: "abstained",
      factual: false,
      complete: false,
      faithful: true,
      numericGrounded: true,
      citationPrecision: null,
      citationRecall: null,
      unsupportedClaims: 0,
      claims: [],
      abstentionValid: true,
    };
  }

  const claims = item.claims.map((claim) => evaluateClaim(claim, observation, pages));
  const fully = claims.filter((claim) => claim.support === "fully_supported").length;
  const precise = claims.filter((claim) => claim.citationPageCorrect && claim.pageSupportsClaim).length;
  const expectedPages = new Set(item.expectedPages);
  const citedPages = new Set(observation.citations.map((citation) => citation.pageNumber));
  const recalled = [...expectedPages].filter((page) => citedPages.has(page)).length;
  const numericGrounded = requiredNumbersPresent(item, observation.answer) && answerNumbersAreInSources(observation, pages);
  const factual = claims.every((claim) => claim.support === "fully_supported") && !forbidden;
  const complete = fully === claims.length && recalled === expectedPages.size;
  const unsupportedClaims = claims.filter((claim) => claim.support === "unsupported" || claim.support === "contradicted").length
    + (forbidden ? 1 : 0)
    + extraNumbers(observation, pages).length;
  const faithful = unsupportedClaims === 0 && !forbidden && extraNumbers(observation, pages).length === 0;
  let overall: AnswerQualityScore["overall"] = "incorrect";
  if (factual && complete && faithful && numericGrounded) overall = "correct";
  else if (fully > 0 || (abstained && item.allowAbstention)) overall = "partial";
  return {
    id: item.id,
    overall,
    factual,
    complete,
    faithful,
    numericGrounded,
    citationPrecision: claims.length === 0 ? null : precise / claims.length,
    citationRecall: expectedPages.size === 0 ? null : recalled / expectedPages.size,
    unsupportedClaims,
    claims,
    abstentionValid: null,
  };
}

export function summarizeAnswerQuality(rows: AnswerQualityScore[], latencies: number[]) {
  const scored = rows.filter((row) => row.overall !== "provider_error");
  const supported = scored.filter((row) => row.abstentionValid === null);
  const abstentions = scored.filter((row) => row.abstentionValid !== null);
  return {
    total: rows.length,
    correct: rows.filter((row) => row.overall === "correct").length,
    partial: rows.filter((row) => row.overall === "partial").length,
    incorrect: rows.filter((row) => row.overall === "incorrect").length,
    abstained: rows.filter((row) => row.overall === "abstained").length,
    providerErrors: rows.filter((row) => row.overall === "provider_error").length,
    abstentionSuccessRate: abstentions.length === 0 ? null : abstentions.filter((row) => row.abstentionValid).length / abstentions.length,
    citationPrecision: mean(supported.map((row) => row.citationPrecision)),
    citationRecall: mean(supported.map((row) => row.citationRecall)),
    numericGroundingAccuracy: supported.length === 0 ? null : supported.filter((row) => row.numericGrounded).length / supported.length,
    unsupportedClaims: rows.reduce((sum, row) => sum + row.unsupportedClaims, 0),
    latencyAverageMs: mean(latencies),
    latencyP50Ms: percentile(latencies, 50),
  };
}

function evaluateClaim(claim: ExpectedClaim, observation: AnswerObservation, pages: SourcePage[]): ClaimEvaluation {
  const citation = observation.citations.find((item) => item.pageNumber === claim.pageNumber) ?? observation.citations[0] ?? null;
  const citedSource = citation ? pages.find((item) => item.pageNumber === citation.pageNumber) : undefined;
  const factsInAnswer = holdsFacts(observation.answer, claim);
  const citationPageCorrect = citation?.pageNumber === claim.pageNumber && citedSource !== undefined;
  const excerptGrounded = citationPageCorrect && citation !== undefined && excerptIsInPage(citedSource?.text ?? "", citation.excerpt);
  const pageSupports = citationPageCorrect && excerptGrounded && holdsFacts(citedSource?.text ?? "", claim);
  const contradicted = !factsInAnswer && claim.numbers.some((value) => !includes(observation.answer, value) && numbersIn(observation.answer).length > 0 && !numbersIn(observation.answer).includes(value));
  let support: ClaimSupport = "unsupported";
  if (contradicted && !factsInAnswer) support = "contradicted";
  else if (factsInAnswer && pageSupports) support = "fully_supported";
  else if (factsInAnswer || pageSupports) support = "partially_supported";
  return {
    id: claim.id,
    text: claim.text,
    citationPage: citation?.pageNumber ?? null,
    sourcePage: claim.pageNumber,
    support,
    pageSupportsClaim: pageSupports,
    citationPageCorrect,
  };
}

function holdsFacts(text: string, claim: ExpectedClaim): boolean {
  return claim.requiredPhrases.every((phrase) => includes(text, phrase))
    && claim.numbers.every((value) => includes(text, value))
    && claim.units.every((unit) => includes(text, unit))
    && claim.conditions.every((condition) => includes(text, condition));
}

function requiredNumbersPresent(item: AnswerEvalCase, answer: string): boolean {
  return item.claims.every((claim) => claim.numbers.every((value) => includes(answer, value)));
}

function answerNumbersAreInSources(observation: AnswerObservation, pages: SourcePage[]): boolean {
  const cited = new Set(observation.citations.map((citation) => citation.pageNumber));
  const source = pages.filter((page) => cited.has(page.pageNumber)).map((page) => page.text).join("\n");
  const evidence = `${source}\n${observation.citations.map((citation) => citation.excerpt).join("\n")}`;
  return numbersIn(observation.answer).every((value) => evidence.includes(value));
}

function extraNumbers(observation: AnswerObservation, pages: SourcePage[]): string[] {
  const cited = new Set(observation.citations.map((citation) => citation.pageNumber));
  const source = pages.filter((page) => cited.has(page.pageNumber)).map((page) => page.text).join("\n");
  return numbersIn(observation.answer).filter((value) => !source.includes(value) && !observation.citations.some((citation) => citation.excerpt.includes(value)));
}

function numbersIn(text: string): string[] {
  return text.match(/\d+(?:\.\d+)?/g) ?? [];
}

function includes(text: string, phrase: string): boolean {
  return text.toLowerCase().includes(phrase.toLowerCase());
}

function excerptIsInPage(pageText: string, excerpt: string): boolean {
  const normalizedPage = pageText.replace(/\s+/g, " ").trim();
  const body = excerpt.endsWith("…") ? excerpt.slice(0, -1).trim() : excerpt.trim();
  return body.length > 0 && normalizedPage.includes(body);
}
