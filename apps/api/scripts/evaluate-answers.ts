import { performance } from "node:perf_hooks";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  classifyProviderFailure,
  keepSuccessfulRecords,
  remainingQuestionIds,
  stopsEvaluation,
  type ScoredRecord,
} from "../src/evaluation/answer-quality";
import {
  evaluationStackEnabled,
  formatEvaluationFailure,
  readEvaluationDocument,
  resolveImportedMongoose,
} from "../src/evaluation/live-answer-eval";

const DOCUMENT_ID = "6b1ccca5ad7a79ebcbcd118c";
const FILENAME = "northstar-evaluation.pdf";
const PROGRESS = path.join(__dirname, "..", "tmp", "answer-eval-progress.json");

async function main(): Promise<number> {
  if (process.env.ENABLE_LIVE_ANSWER_EVAL !== "true") {
    process.stdout.write("Skipped live answer evaluation. Set ENABLE_LIVE_ANSWER_EVAL=true to run it. No Gemini request was made.\n");
    return 0;
  }
  let stage = "load_dependencies";
  let connected = false;
  let exitCode = 0;
  const disconnect = { current: null as null | (() => Promise<void>) };
  try {
    const { connectToDatabase, disconnectFromDatabase } = await import("../src/config/database");
    const { env } = await import("../src/config/env");
    const { evaluateAnswerQuality, summarizeAnswerQuality } = await import("../src/evaluation/answer-quality");
    const { createGeminiEmbeddingProvider } = await import("../src/services/embeddings/gemini-embedding.provider");
    const { HttpError } = await import("../src/utils/http-error");
    const { defaultQa } = await import("../src/modules/documents/documents.routes");
    const { mongooseDocumentStore } = await import("../src/modules/documents/documents.store");
    const { createKeywordSearchStore } = await import("../src/modules/retrieval/retrieval.keyword");
    const { createVectorSearchStore, mongooseRetrievalReadiness } = await import("../src/modules/retrieval/retrieval.persistence");
    const { answerDocumentQuestion } = await import("../src/modules/qa/qa.service");
    const { createGeminiGenerationProvider } = await import("../src/services/generation/gemini-generation.provider");
    const { NORTHSTAR_ANSWER_CASES, northstarPages } = await import("../test/fixtures/northstar-answers");
    const mongooseModule = await import("mongoose");
    const resume = process.argv.includes("--resume");
    const previous = resume ? await readProgress() : [];
    const pending = remainingQuestionIds(NORTHSTAR_ANSWER_CASES.map((item) => item.id), previous);
    const silentLog = { info() {}, error() {} };
    disconnect.current = () => disconnectFromDatabase(undefined, silentLog);
    stage = "connect_database";
    await connectToDatabase(undefined, silentLog);
    connected = true;
    stage = "resolve_document";
    const owned = await readEvaluationDocument(resolveImportedMongoose(mongooseModule), DOCUMENT_ID, FILENAME);
    if (!owned) {
      process.stdout.write(`${JSON.stringify({ stopped: true, reason: "document_not_found" })}\n`);
      exitCode = 2;
    } else {
      stage = "prepare_answer_path";
      const retrieval = {
        documents: mongooseDocumentStore,
        readiness: mongooseRetrievalReadiness,
        provider: createGeminiEmbeddingProvider({
          apiKey: env.GEMINI_API_KEY,
          model: env.GEMINI_EMBEDDING_MODEL,
          dimensions: env.GEMINI_EMBEDDING_DIMENSIONS,
          timeoutMs: env.EMBEDDING_TIMEOUT_MS,
        }),
        vectors: createVectorSearchStore({ indexName: env.VECTOR_SEARCH_INDEX, timeoutMs: env.VECTOR_SEARCH_TIMEOUT_MS }),
        maxRetries: env.EMBEDDING_MAX_RETRIES,
        defaultLimit: env.VECTOR_SEARCH_DEFAULT_LIMIT,
        maxLimit: Math.max(env.VECTOR_SEARCH_MAX_LIMIT, env.RAG_MAX_CHUNKS),
        numCandidates: Math.max(env.RAG_NUM_CANDIDATES, env.RAG_MAX_CHUNKS),
        indexName: env.VECTOR_SEARCH_INDEX,
      };
      const qa = defaultQa(retrieval);
      qa.generator = createGeminiGenerationProvider({
        apiKey: env.GEMINI_API_KEY,
        model: env.GEMINI_GENERATION_MODEL,
        timeoutMs: env.GEMINI_GENERATION_TIMEOUT_MS,
        thinkingBudget: env.GEMINI_THINKING_BUDGET,
        includeThoughts: env.GEMINI_INCLUDE_THOUGHTS,
        maxAttempts: env.GEMINI_GENERATION_MAX_ATTEMPTS,
      });
      qa.hybrid = {
        retrieval,
        keywords: createKeywordSearchStore({ indexName: env.KEYWORD_SEARCH_INDEX, timeoutMs: env.VECTOR_SEARCH_TIMEOUT_MS }),
        enabled: env.HYBRID_SEARCH_ENABLED,
        semanticCandidates: env.HYBRID_SEMANTIC_CANDIDATES,
        keywordCandidates: env.HYBRID_KEYWORD_CANDIDATES,
        rrfK: env.HYBRID_RRF_K,
      };
      const pages = northstarPages();
      const saved = [...previous];
      const latencies: number[] = [];
      let stopped: string | null = null;
      stage = "evaluate_questions";
      for (const id of pending) {
        const item = NORTHSTAR_ANSWER_CASES.find((candidate) => candidate.id === id);
        if (!item) continue;
        const started = performance.now();
        try {
          const result = await answerDocumentQuestion({ ownerId: owned.ownerId, documentId: DOCUMENT_ID, question: item.question }, qa);
          const latencyMs = Math.round(performance.now() - started);
          latencies.push(latencyMs);
          const geminiCalled = result.evidence.assessmentMetadata.generationPermitted;
          const score = evaluateAnswerQuality(item, {
            answer: result.answer,
            insufficientContext: result.insufficientContext,
            citations: result.sources.map((source) => ({ pageNumber: source.pageNumber, excerpt: source.excerpt })),
            geminiCalled,
            evidenceDecision: result.evidence.decision,
          }, pages);
          const next = keepSuccessfulRecords(saved, { id, status: "scored", score });
          saved.splice(0, saved.length, ...next);
          await writeProgress(saved);
          process.stdout.write(`${JSON.stringify({ id, decision: result.evidence.decision, geminiCalled, overall: score.overall, latencyMs })}\n`);
        } catch (error: unknown) {
          const statusCode = error instanceof HttpError ? error.statusCode : 0;
          const providerCode = error instanceof HttpError ? error.providerCode : null;
          const kind = classifyProviderFailure(statusCode, providerCode);
          process.stdout.write(`${JSON.stringify({ id, providerError: kind, statusCode, stage: "evaluate_questions" })}\n`);
          if (stopsEvaluation(kind)) {
            stopped = kind;
            break;
          }
        }
      }
      stage = "summarize";
      process.stdout.write(`${JSON.stringify({
        live: true,
        resumed: resume,
        stopped,
        completed: saved.map((row) => row.id),
        remaining: remainingQuestionIds(NORTHSTAR_ANSWER_CASES.map((item) => item.id), saved),
        summary: summarizeAnswerQuality(saved.map((row) => row.score), latencies),
        persistedConversations: false,
      }, null, 2)}\n`);
      exitCode = stopped ? 2 : 0;
    }
  } catch (error: unknown) {
    process.stderr.write(formatEvaluationFailure(error, stage, evaluationStackEnabled(process.env)));
    exitCode = 1;
  } finally {
    if (connected && disconnect.current) {
      try {
        await disconnect.current();
      } catch (error: unknown) {
        if (exitCode === 0) {
          process.stderr.write(formatEvaluationFailure(error, "disconnect_database", evaluationStackEnabled(process.env)));
          exitCode = 1;
        }
      }
    }
  }
  return exitCode;
}

async function readProgress(): Promise<ScoredRecord[]> {
  try {
    const raw = await readFile(PROGRESS, "utf8");
    const parsed = JSON.parse(raw) as ScoredRecord[];
    return Array.isArray(parsed) ? parsed.filter((row) => row.status === "scored" && row.score) : [];
  } catch {
    return [];
  }
}

async function writeProgress(rows: ScoredRecord[]): Promise<void> {
  await mkdir(path.dirname(PROGRESS), { recursive: true });
  await writeFile(PROGRESS, JSON.stringify(rows));
}

main().then((code) => {
  process.exitCode = code;
}).catch((error: unknown) => {
  process.stderr.write(formatEvaluationFailure(error, "startup", evaluationStackEnabled(process.env)));
  process.exitCode = 1;
});
