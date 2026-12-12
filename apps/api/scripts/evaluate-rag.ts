import { performance } from "node:perf_hooks";
import { env } from "../src/config/env";
import { collectReadiness } from "../src/diagnostics/collect-readiness";
import {
  aggregateRagRounds,
  answerFailureCategory,
  mean,
  nextRoundSkipReason,
  percentile,
  ragEvaluationExitCode,
  scoreAnswer,
  scoreRetrieval,
  summarizeRagEvaluation,
  type RagQuestionResult,
  type RetrievedSection,
} from "../src/evaluation/rag-metrics";
import { NORTHSTAR_QUESTIONS, NORTHSTAR_QUESTION_TEXT } from "../test/fixtures/northstar-policy";
import { api, openLiveClient, uploadNorthstar, waitForIndexedEmbeddings } from "../test/integration/live/session";

async function main(): Promise<number> {
if (process.env.ENABLE_LIVE_INTEGRATION_TESTS !== "true") {
  process.stdout.write("Skipped RAG evaluation. Set ENABLE_LIVE_INTEGRATION_TESTS=true to run it. No Gemini request was made.\n");
  return 0;
}

const readiness = await collectReadiness();
if (readiness.mongodb.status !== "ready" || readiness.gemini.status !== "ready" || readiness.vectorIndex.status !== "ready") {
  process.stdout.write(`${JSON.stringify({
    skipped: true,
    mongodb: readiness.mongodb.status,
    gemini: readiness.gemini.status,
    vectorIndex: readiness.vectorIndex.status,
    detail: readiness.vectorIndex.detail,
  })}\n`);
  return 0;
}

const client = await openLiveClient();
const rounds: RoundReport[] = [];
const skippedRounds: Array<{ round: number; reason: string }> = [];
try {
  const documentId = await uploadNorthstar(client);
  const extractStarted = performance.now();
  const processed = await api(client.baseUrl, `/api/documents/${documentId}/process`, client.account.token, {});
  const extractionMs = elapsed(extractStarted);
  if (processed.status !== 200) throw new Error(`Extraction failed with status ${processed.status}.`);
  const chunkStarted = performance.now();
  const chunked = await api(client.baseUrl, `/api/documents/${documentId}/chunk`, client.account.token, {});
  const chunkingMs = elapsed(chunkStarted);
  if (chunked.status !== 200) throw new Error(`Chunking failed with status ${chunked.status}.`);
  const embedStarted = performance.now();
  const embedded = await api(client.baseUrl, `/api/documents/${documentId}/embed`, client.account.token, {});
  const embeddingMs = elapsed(embedStarted);
  if (embedded.status !== 200) throw new Error(`Embedding failed with status ${embedded.status}.`);
  await waitForIndexedEmbeddings(documentId, client.account.ownerId);

  let skipReason: string | null = null;
  for (let round = 1; round <= env.RAG_EVAL_ROUNDS; round += 1) {
    if (skipReason) {
      skippedRounds.push({ round, reason: skipReason });
      continue;
    }
    const measured = await runRound(client.baseUrl, documentId, client.account.token);
    const summary = summarizeRagEvaluation(measured.rows);
    rounds.push({ round, ...summary, questions: measured.rows, extractionMs, chunkingMs, embeddingMs, ...measured.timings });
    skipReason = nextRoundSkipReason(measured.rows);
  }

  const aggregate = aggregateRagRounds(rounds);
  process.stdout.write(`${JSON.stringify({
    live: true,
    requestedRounds: env.RAG_EVAL_ROUNDS,
    completedRounds: rounds.length,
    skippedRounds,
    rounds,
    aggregate,
    model: env.GEMINI_GENERATION_MODEL,
    thinkingBudget: env.GEMINI_THINKING_BUDGET,
    includeThoughts: env.GEMINI_INCLUDE_THOUGHTS,
    timeoutMs: env.GEMINI_GENERATION_TIMEOUT_MS,
    maxAttempts: env.GEMINI_GENERATION_MAX_ATTEMPTS,
  })}\n`);
  return ragEvaluationExitCode(rounds, skippedRounds.length);
} finally {
  await client.close();
}
}

type RoundReport = ReturnType<typeof summarizeRagEvaluation> & {
  round: number;
  questions: RagQuestionResult[];
  extractionMs: number;
  chunkingMs: number;
  embeddingMs: number;
  searchMs: { average: number | null; p50: number | null };
  answerMs: { average: number | null; p50: number | null };
  tokens: { input: number | null; output: number | null; total: number | null };
};

async function runRound(baseUrl: string, documentId: string, token: string): Promise<{
  rows: RagQuestionResult[];
  timings: {
    searchMs: { average: number | null; p50: number | null };
    answerMs: { average: number | null; p50: number | null };
    tokens: { input: number | null; output: number | null; total: number | null };
  };
}> {
  const rows: RagQuestionResult[] = [];
  const inputTokens: number[] = [];
  const outputTokens: number[] = [];
  const totalTokens: number[] = [];
  let usageMissing = false;
  const searchLatencies: number[] = [];
  const answerLatencies: number[] = [];
  for (const expectation of NORTHSTAR_QUESTIONS) {
    const question = NORTHSTAR_QUESTION_TEXT[expectation.id];
    if (!question) throw new Error(`Missing question text for ${expectation.id}.`);
    const searchStarted = performance.now();
    const search = await api(baseUrl, `/api/documents/${documentId}/search`, token, { query: question });
    const searchMs = elapsed(searchStarted);
    searchLatencies.push(searchMs);
    if (search.status !== 200) {
      rows.push(unanswered(expectation.id, search.status, searchMs));
      continue;
    }
    const retrieved = readResults(search.body);
    const retrieval = scoreRetrieval(expectation.expectedPages, retrieved, env.RAG_MAX_CHUNKS);
    const answerStarted = performance.now();
    const asked = await api(baseUrl, `/api/documents/${documentId}/ask`, token, { question });
    const answerMs = elapsed(answerStarted);
    answerLatencies.push(answerMs);
    if (asked.status !== 200) {
      rows.push({
        ...unanswered(expectation.id, search.status, searchMs),
        retrievalEmpty: retrieval.empty,
        recallAtK: retrieval.recallAtK,
        precisionAtK: retrieval.precisionAtK,
        reciprocalRank: retrieval.reciprocalRank,
        answerStatus: asked.status,
        providerStatus: readProviderStatus(asked.body),
        providerCode: readProviderCode(asked.body),
        answerFailureCategory: answerFailureCategory({
          httpStatus: asked.status,
          providerStatus: readProviderStatus(asked.body),
          providerCode: readProviderCode(asked.body),
        }),
        answerMs,
      });
      continue;
    }
    const observation = readAnswer(asked.body);
    const answer = scoreAnswer(expectation, observation, retrieved);
    const usage = readUsage(asked.body);
    if (!usage) usageMissing = true;
    else {
      if (usage.input !== null) inputTokens.push(usage.input);
      if (usage.output !== null) outputTokens.push(usage.output);
      if (usage.total !== null) totalTokens.push(usage.total);
    }
    rows.push({
      id: expectation.id,
      retrievalStatus: search.status,
      retrievalEmpty: retrieval.empty,
      recallAtK: retrieval.recallAtK,
      precisionAtK: retrieval.precisionAtK,
      reciprocalRank: retrieval.reciprocalRank,
      answerStatus: asked.status,
      providerStatus: null,
      providerCode: null,
      answerFailureCategory: null,
      searchMs,
      answerMs,
      correct: answer.correct,
      citationsValid: answer.citationsValid,
      pagesAccurate: answer.pagesAccurate,
      citationCoverage: answer.citationCoverage,
      insufficientHandled: answer.insufficientHandled,
      supported: answer.supported,
      model: readModel(asked.body),
    });
  }
  return {
    rows,
    timings: {
      searchMs: { average: mean(searchLatencies), p50: percentile(searchLatencies, 50) },
      answerMs: { average: mean(answerLatencies), p50: percentile(answerLatencies, 50) },
      tokens: usageMissing || inputTokens.length === 0 ? { input: null, output: null, total: null } : {
        input: sum(inputTokens),
        output: sum(outputTokens),
        total: sum(totalTokens),
      },
    },
  };
}

main().then((code) => {
  process.exit(code);
}).catch(() => {
  process.stderr.write("RAG evaluation could not be completed.\n");
  process.exit(1);
});

function unanswered(id: string, retrievalStatus: number, searchMs: number): RagQuestionResult {
  return {
    id,
    retrievalStatus,
    retrievalEmpty: null,
    recallAtK: null,
    precisionAtK: null,
    reciprocalRank: null,
    answerStatus: null,
    providerStatus: null,
    providerCode: null,
    answerFailureCategory: null,
    searchMs,
    answerMs: null,
    correct: null,
    citationsValid: null,
    pagesAccurate: null,
    citationCoverage: null,
    insufficientHandled: null,
    supported: null,
    model: null,
  };
}

function elapsed(started: number): number {
  return Math.round(performance.now() - started);
}

function readResults(body: unknown): RetrievedSection[] {
  const results = read(body, "data", "results");
  if (!Array.isArray(results)) return [];
  return results.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string" || typeof record.text !== "string") return [];
    if (typeof record.pageNumber !== "number" || typeof record.score !== "number") return [];
    return [{ id: record.id, pageNumber: record.pageNumber, text: record.text, score: record.score }];
  });
}

function readAnswer(body: unknown) {
  const sources = read(body, "data", "sources");
  return {
    answer: typeof read(body, "data", "answer") === "string" ? String(read(body, "data", "answer")) : "",
    insufficientContext: read(body, "data", "insufficientContext") === true,
    sources: Array.isArray(sources)
      ? sources.flatMap((item) => {
          if (!item || typeof item !== "object") return [];
          const record = item as Record<string, unknown>;
          if (typeof record.chunkId !== "string" || typeof record.pageNumber !== "number" || typeof record.excerpt !== "string") return [];
          return [{ chunkId: record.chunkId, pageNumber: record.pageNumber, excerpt: record.excerpt }];
        })
      : [],
  };
}

function readUsage(body: unknown): { input: number | null; output: number | null; total: number | null } | null {
  const usage = read(body, "data", "usage");
  if (!usage || typeof usage !== "object") return null;
  const record = usage as Record<string, unknown>;
  return {
    input: typeof record.promptTokens === "number" ? record.promptTokens : null,
    output: typeof record.outputTokens === "number" ? record.outputTokens : null,
    total: typeof record.totalTokens === "number" ? record.totalTokens : null,
  };
}

function readModel(body: unknown): string | null {
  const model = read(body, "data", "model");
  return typeof model === "string" ? model : null;
}

function readProviderStatus(body: unknown): number | null {
  const status = read(body, "providerStatus");
  return typeof status === "number" && Number.isFinite(status) ? status : null;
}

function readProviderCode(body: unknown): string | null {
  const code = read(body, "providerCode");
  return typeof code === "string" && code.length > 0 && code.length <= 64 ? code : null;
}

function read(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!current || typeof current !== "object" || !(key in current)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
