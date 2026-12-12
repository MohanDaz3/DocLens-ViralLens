import { embeddingsAvailable, type EmbeddingAvailability } from "./search";

export const ASK_QUESTION_MAX = 2000;

export type AnswerSource = {
  chunkId: string;
  pageNumber: number;
  chunkIndex: number;
  excerpt: string;
};

export type AnswerPayload = {
  documentId: string;
  question: string;
  answer: string;
  insufficientContext: boolean;
  sources: AnswerSource[];
  model: string;
  usage: {
    promptTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
  } | null;
  partialRetrieval: boolean;
};

export type AskSession = {
  documentId: string;
  draft: string;
  asking: boolean;
  error: string | null;
  result: AnswerPayload | null;
};

export type CitationLine = {
  key: string;
  page: string;
  excerpt: string;
};

export type AskView = {
  visible: boolean;
  draft: string;
  asking: boolean;
  buttonDisabled: boolean;
  error: string | null;
  answer: string | null;
  insufficient: boolean;
  partialWarning: string | null;
  citations: CitationLine[];
};

const PARTIAL_WARNING = "Some sections are not embedded yet. The answer uses the sections that are ready.";

export function idleAsk(documentId: string): AskSession {
  return { documentId, draft: "", asking: false, error: null, result: null };
}

export function visibleAsk(session: AskSession | null, documentId: string): AskSession {
  if (!session || session.documentId !== documentId) return idleAsk(documentId);
  return session;
}

export function updateAskDraft(session: AskSession | null, documentId: string, draft: string): AskSession {
  const current = visibleAsk(session, documentId);
  return { ...current, draft, error: null };
}

export function startAsk(
  session: AskSession | null,
  documentId: string,
): { ok: true; question: string; session: AskSession } | { ok: false; session: AskSession } {
  const current = visibleAsk(session, documentId);
  if (current.asking) return { ok: false, session: current };
  const question = current.draft.trim();
  if (!question) {
    return { ok: false, session: { ...current, error: "Enter a question about this document.", result: null } };
  }
  if (question.length > ASK_QUESTION_MAX) {
    return { ok: false, session: { ...current, error: "That question is too long.", result: null } };
  }
  return {
    ok: true,
    question,
    session: { ...current, draft: question, asking: true, error: null, result: null },
  };
}

export function completeAsk(session: AskSession, documentId: string, result: AnswerPayload): AskSession {
  if (session.documentId !== documentId || !session.asking) return session;
  return { ...session, asking: false, error: null, result };
}

export function failAsk(session: AskSession, documentId: string, message: string): AskSession {
  if (session.documentId !== documentId || !session.asking) return session;
  return { ...session, asking: false, error: message, result: null };
}

export function citationLines(sources: AnswerSource[]): CitationLine[] {
  return sources.map((source) => ({
    key: source.chunkId,
    page: `Page ${source.pageNumber}`,
    excerpt: source.excerpt,
  }));
}

export function askView(session: AskSession | null, documentId: string, embedding: EmbeddingAvailability): AskView {
  const current = visibleAsk(session, documentId);
  const result = current.result;
  return {
    visible: embeddingsAvailable(embedding),
    draft: current.draft,
    asking: current.asking,
    buttonDisabled: current.asking,
    error: current.error,
    answer: result?.answer ?? null,
    insufficient: Boolean(result?.insufficientContext),
    partialWarning: result?.partialRetrieval ? PARTIAL_WARNING : null,
    citations: result ? citationLines(result.sources) : [],
  };
}
