export const SEARCH_QUERY_MAX = 2000;

export type SearchHit = {
  id: string;
  documentId: string;
  pageNumber: number;
  chunkIndex: number;
  text: string;
  tokenCount: number;
  score: number;
};

export type SearchPayload = {
  documentId: string;
  query: string;
  count: number;
  partial: boolean;
  message: string | null;
  results: SearchHit[];
};

export type EmbeddingAvailability = {
  status: string;
  embeddedChunks: number;
} | null;

export type SearchSession = {
  documentId: string;
  draft: string;
  searching: boolean;
  error: string | null;
  result: SearchPayload | null;
};

export type SearchLine = {
  key: string;
  page: string;
  text: string;
  score: string;
};

export type SearchView = {
  visible: boolean;
  draft: string;
  searching: boolean;
  buttonDisabled: boolean;
  error: string | null;
  partialNote: string | null;
  empty: boolean;
  lines: SearchLine[];
};

const PARTIAL_NOTE = "Some sections are not embedded yet. Search uses the sections that are ready.";

export function idleSearch(documentId: string): SearchSession {
  return { documentId, draft: "", searching: false, error: null, result: null };
}

export function visibleSearch(session: SearchSession | null, documentId: string): SearchSession {
  if (!session || session.documentId !== documentId) return idleSearch(documentId);
  return session;
}

export function embeddingsAvailable(embedding: EmbeddingAvailability): boolean {
  if (!embedding || embedding.embeddedChunks < 1) return false;
  return embedding.status === "ready" || embedding.status === "failed";
}

export function partialEmbeddingNote(embedding: EmbeddingAvailability): string | null {
  if (embedding?.status === "failed" && embedding.embeddedChunks > 0) return PARTIAL_NOTE;
  return null;
}

export function updateDraft(session: SearchSession | null, documentId: string, draft: string): SearchSession {
  const current = visibleSearch(session, documentId);
  return { ...current, draft, error: null };
}

export function startSearch(
  session: SearchSession | null,
  documentId: string,
): { ok: true; query: string; session: SearchSession } | { ok: false; session: SearchSession } {
  const current = visibleSearch(session, documentId);
  if (current.searching) return { ok: false, session: current };
  const query = current.draft.trim();
  if (!query) {
    return {
      ok: false,
      session: { ...current, error: "Enter a question about this document." },
    };
  }
  if (query.length > SEARCH_QUERY_MAX) {
    return { ok: false, session: { ...current, error: "That question is too long." } };
  }
  return {
    ok: true,
    query,
    session: { ...current, draft: query, searching: true, error: null },
  };
}

export function completeSearch(session: SearchSession, documentId: string, result: SearchPayload): SearchSession {
  if (session.documentId !== documentId || !session.searching) return session;
  const results = rankedResults(result.results);
  return {
    ...session,
    searching: false,
    error: null,
    result: { ...result, results, count: results.length },
  };
}

export function failSearch(session: SearchSession, documentId: string, message: string): SearchSession {
  if (session.documentId !== documentId || !session.searching) return session;
  return { ...session, searching: false, error: message };
}

export function formatSimilarity(score: number): string {
  if (!Number.isFinite(score)) return "No score";
  const percent = Math.round(Math.min(1, Math.max(0, score)) * 100);
  return `${percent}% match`;
}

export function rankedResults(results: SearchHit[]): SearchHit[] {
  return results
    .map((hit, index) => ({ hit, index }))
    .sort((left, right) => right.hit.score - left.hit.score || left.index - right.index)
    .map((item) => item.hit);
}

export function searchResultLines(results: SearchHit[]): SearchLine[] {
  return rankedResults(results).map((hit) => ({
    key: hit.id,
    page: `Page ${hit.pageNumber}`,
    text: hit.text,
    score: formatSimilarity(hit.score),
  }));
}

export function searchView(
  session: SearchSession | null,
  documentId: string,
  embedding: EmbeddingAvailability,
): SearchView {
  const current = visibleSearch(session, documentId);
  const lines = current.result ? searchResultLines(current.result.results) : [];
  const partialNote = current.result?.partial
    ? current.result.message
    : partialEmbeddingNote(embedding);
  return {
    visible: embeddingsAvailable(embedding),
    draft: current.draft,
    searching: current.searching,
    buttonDisabled: current.searching,
    error: current.error,
    partialNote,
    empty: Boolean(current.result && lines.length === 0 && !current.searching),
    lines,
  };
}
