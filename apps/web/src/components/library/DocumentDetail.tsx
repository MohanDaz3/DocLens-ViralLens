"use client";

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { apiRequest, postJson } from "@/lib/api";
import {
  documentStatusLabel,
  type EmbeddingStatusPayload,
  type EmbeddingSummary,
  type ExtractedPageList,
  type LibraryDocument,
  type TextChunk,
  type TextChunkList,
} from "@/lib/documents";
import {
  completeSearch,
  failSearch,
  embeddingsAvailable,
  searchView,
  startSearch,
  updateDraft,
  type SearchPayload,
  type SearchSession,
} from "@/lib/search";
import {
  beginConversationSend,
  cancelConversationDelete,
  completeConversationSend,
  conversationMessageBody,
  failConversationSend,
  idleConversation,
  openConversation,
  recordFailedSend,
  requestConversationDelete,
  showConversations,
  updateConversationDraft,
  type ConversationMessage,
  type ConversationSession,
  type ConversationSummary,
} from "@/lib/conversation";

export function DocumentDetail({
  documentId,
  onBack,
}: {
  documentId: string;
  onBack: () => void;
}) {
  const [detail, setDetail] = useState<ExtractedPageList | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [chunks, setChunks] = useState<TextChunkList | null>(null);
  const [chunkPage, setChunkPage] = useState(1);
  const [preparing, setPreparing] = useState(false);
  const [chunkError, setChunkError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [embeddingError, setEmbeddingError] = useState<string | null>(null);
  const [embeddingProgress, setEmbeddingProgress] = useState<{ documentId: string; embedding: EmbeddingSummary } | null>(null);
  const [searchSession, setSearchSession] = useState<SearchSession | null>(null);
  const [conversationSession, setConversationSession] = useState<ConversationSession | null>(null);

  useEffect(() => {
    let cancelled = false;
    void apiRequest<ExtractedPageList>(`/api/documents/${documentId}/pages?page=${page}&limit=20`).then((result) => {
      if (cancelled) return;
      if (!result.success) {
        setError(result.message);
        setDetail(null);
        return;
      }
      setDetail(result.data);
      setError(null);
    });
    return () => {
      cancelled = true;
    };
  }, [documentId, page]);

  useEffect(() => {
    if (detail?.document.chunking?.status !== "ready") return;
    let cancelled = false;
    void apiRequest<TextChunkList>(`/api/documents/${documentId}/chunks?page=${chunkPage}&limit=20`).then((result) => {
      if (cancelled) return;
      if (!result.success) {
        setChunkError(result.message);
        setChunks(null);
        return;
      }
      setChunks(result.data);
      setChunkError(null);
    });
    return () => {
      cancelled = true;
    };
  }, [detail?.document.chunking, documentId, chunkPage]);

  useEffect(() => {
    if (detail?.document.embedding?.status !== "processing") return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void apiRequest<EmbeddingStatusPayload>(`/api/documents/${documentId}/embedding-status`).then((result) => {
        if (cancelled || !result.success) return;
        setEmbeddingProgress({ documentId, embedding: result.data.embedding });
        if (result.data.embedding.status !== "processing") {
          setDetail((current) => (current ? { ...current, document: result.data.document } : current));
        }
      });
    }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [detail?.document.embedding?.status, documentId]);

  async function refreshEmbedding() {
    const result = await apiRequest<EmbeddingStatusPayload>(`/api/documents/${documentId}/embedding-status`);
    if (!result.success) return;
    setEmbeddingProgress({ documentId, embedding: result.data.embedding });
    setDetail((current) => (current ? { ...current, document: result.data.document } : current));
  }

  async function generateEmbeddings() {
    setGenerating(true);
    setEmbeddingError(null);
    const timer = window.setInterval(() => {
      void refreshEmbedding();
    }, 1500);
    const result = await postJson<EmbeddingStatusPayload>(`/api/documents/${documentId}/embed`, {});
    window.clearInterval(timer);
    setGenerating(false);
    if (!result.success) {
      setEmbeddingError(result.message);
      await refreshEmbedding();
      return;
    }
    setEmbeddingProgress({ documentId, embedding: result.data.embedding });
    setDetail((current) => (current ? { ...current, document: result.data.document } : current));
  }

  async function prepareSections() {
    setPreparing(true);
    setChunkError(null);
    const result = await postJson<{ document: LibraryDocument }>(`/api/documents/${documentId}/chunk`, {});
    setPreparing(false);
    if (!result.success) {
      setChunkError(result.message);
      return;
    }
    setDetail((current) => (current ? { ...current, document: result.data.document } : current));
    if (result.data.document.chunking?.status === "failed") {
      setChunkError(result.data.document.chunking.message ?? "Text sections could not be prepared.");
    }
    setChunkPage(1);
  }

  const document = detail?.document;
  const totalPages = Math.max(1, Math.ceil((detail?.total ?? 0) / (detail?.limit ?? 20)));

  return (
    <section className="mt-12">
      <button type="button" onClick={onBack} className="text-sm font-medium text-teal">
        Back to library
      </button>
      {error ? (
        <p className="mt-6 text-sm text-ink" role="alert">
          {error}
        </p>
      ) : null}
      {!detail && !error ? <p className="mt-10 text-sm text-muted">Loading this document.</p> : null}
      {document ? (
        <div className="mt-8">
          <h2 className="font-display text-3xl tracking-tight break-words">{document.originalName}</h2>
          <p className="mt-3 text-sm text-muted">
            {document.pageCount === null ? "Page count pending" : `${document.pageCount} pages`} ·{" "}
            {documentStatusLabel(document.status)}
          </p>
          {document.processing?.message ? (
            <p className="mt-4 max-w-2xl text-sm leading-6 text-ink">{document.processing.message}</p>
          ) : null}
          <Sections
            document={document}
            chunks={chunks?.document.id === documentId ? chunks : null}
            chunkPage={chunkPage}
            preparing={preparing}
            chunkError={chunkError}
            onPrepare={() => void prepareSections()}
            onChunkPage={setChunkPage}
          />
          <Embeddings
            document={document}
            progress={embeddingProgress?.documentId === documentId ? embeddingProgress.embedding : null}
            generating={generating}
            error={embeddingError}
            onGenerate={() => void generateEmbeddings()}
          />
          <SemanticSearch
            documentId={documentId}
            embedding={embeddingProgress?.documentId === documentId ? embeddingProgress.embedding : document.embedding}
            session={searchSession}
            onSession={setSearchSession}
          />
          <ConversationPanel
            documentId={documentId}
            embedding={embeddingProgress?.documentId === documentId ? embeddingProgress.embedding : document.embedding}
            session={conversationSession}
            onSession={setConversationSession}
          />
          <div className="mt-8 grid gap-4">
            {detail?.pages.map((pageItem) => (
              <article id={`document-page-${pageItem.pageNumber}`} key={pageItem.pageNumber} className="border-line bg-paper rounded-2xl border px-5 py-4">
                <h3 className="text-sm font-semibold">Page {pageItem.pageNumber}</h3>
                {pageItem.hasExtractableText ? (
                  <p className="mt-3 text-sm leading-7 whitespace-pre-wrap">{pageItem.text}</p>
                ) : (
                  <p className="mt-3 text-sm text-muted">No extractable text on this page.</p>
                )}
              </article>
            ))}
          </div>
          {totalPages > 1 ? (
            <div className="mt-6 flex items-center justify-between text-sm">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((current) => Math.max(1, current - 1))}
                className="text-teal disabled:opacity-40"
              >
                Earlier pages
              </button>
              <p className="text-muted">
                {detail?.pages[0] && detail.pages[detail.pages.length - 1]
                  ? `Pages ${detail.pages[0].pageNumber}–${detail.pages[detail.pages.length - 1]?.pageNumber}`
                  : "Pages"}
              </p>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((current) => current + 1)}
                className="text-teal disabled:opacity-40"
              >
                Later pages
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function Embeddings({
  document,
  progress,
  generating,
  error,
  onGenerate,
}: {
  document: LibraryDocument;
  progress: EmbeddingSummary | null;
  generating: boolean;
  error: string | null;
  onGenerate: () => void;
}) {
  if (document.chunking?.status !== "ready") return null;
  const embedding = progress ?? document.embedding;
  const status = embedding?.status ?? "pending";
  const running = generating || status === "processing";
  const embedded = embedding?.embeddedChunks ?? 0;
  const failed = embedding?.failedChunks ?? 0;
  const pending = embedding?.pendingChunks ?? 0;
  const total = embedding?.totalChunks ?? 0;
  const complete = status === "ready" && failed === 0 && pending === 0 && total > 0;
  const partial = !running && status === "failed" && embedded > 0;
  const failedAll = !running && status === "failed" && embedded === 0 && pending === 0;

  return (
    <div className="mt-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-display text-2xl tracking-tight">Embeddings</h3>
        {total > 0 ? (
          <p className="text-sm text-muted">
            {embedded} of {total} sections embedded
          </p>
        ) : null}
      </div>
      {running ? (
        <p className="mt-4 text-sm text-muted" role="status">
          Generating embeddings…
        </p>
      ) : null}
      {complete ? <p className="mt-4 text-sm text-muted">Embeddings are ready.</p> : null}
      {partial ? (
        <p className="mt-4 text-sm text-ink" role="status">
          {embedding?.message ?? "Some sections could not be embedded."}
        </p>
      ) : null}
      {failedAll ? (
        <p className="mt-4 text-sm text-ink" role="status">
          {embedding?.message ?? "Embeddings could not be generated."}
        </p>
      ) : null}
      {!running && !complete && !partial && !failedAll && embedding?.message ? (
        <p className="mt-4 text-sm text-muted">{embedding.message}</p>
      ) : null}
      {!running && !complete ? (
        <button
          type="button"
          onClick={onGenerate}
          className="mt-4 inline-flex h-11 items-center justify-center rounded-full bg-teal px-5 text-sm font-medium text-paper"
        >
          Generate embeddings
        </button>
      ) : null}
      {error ? (
        <p className="mt-4 text-sm text-ink" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

const searchFieldClass =
  "h-11 w-full rounded-xl border border-line bg-paper px-3 text-sm text-ink outline-none transition-colors placeholder:text-[#a89888] focus:border-teal focus-visible:ring-2 focus-visible:ring-teal/30";

function SemanticSearch({
  documentId,
  embedding,
  session,
  onSession,
}: {
  documentId: string;
  embedding: EmbeddingSummary | null;
  session: SearchSession | null;
  onSession: (session: SearchSession) => void;
}) {
  const view = searchView(session, documentId, embedding);
  if (!view.visible) return null;

  async function submitSearch() {
    const started = startSearch(session, documentId);
    onSession(started.session);
    if (!started.ok) return;
    const result = await postJson<SearchPayload>(`/api/documents/${documentId}/search`, { query: started.query });
    if (!result.success) {
      onSession(failSearch(started.session, documentId, result.message));
      return;
    }
    onSession(completeSearch(started.session, documentId, result.data));
  }

  return (
    <div className="mt-10">
      <h3 className="font-display text-2xl tracking-tight">Semantic search</h3>
      <p className="mt-3 max-w-2xl text-sm leading-6 text-muted">
        Finds matching sections in this document. It does not write an answer.
      </p>
      {view.partialNote ? <p className="mt-4 max-w-2xl text-sm leading-6 text-ink">{view.partialNote}</p> : null}
      <form
        className="mt-4 max-w-2xl"
        onSubmit={(event) => {
          event.preventDefault();
          void submitSearch();
        }}
      >
        <label className="flex flex-col gap-2 text-sm font-medium" htmlFor={`search-${documentId}`}>
          Question
          <input
            id={`search-${documentId}`}
            value={view.draft}
            maxLength={2000}
            placeholder="Ask about this document"
            onChange={(event) => onSession(updateDraft(session, documentId, event.target.value))}
            className={searchFieldClass}
          />
        </label>
        <button
          type="submit"
          disabled={view.buttonDisabled}
          className="mt-4 inline-flex h-11 items-center justify-center rounded-full bg-teal px-5 text-sm font-medium text-paper disabled:opacity-60"
        >
          Search
        </button>
      </form>
      {view.searching ? (
        <p className="mt-4 text-sm text-muted" role="status">
          Searching…
        </p>
      ) : null}
      {view.error ? (
        <p className="mt-4 text-sm text-ink" role="alert">
          {view.error}
        </p>
      ) : null}
      {view.empty ? (
        <p className="mt-4 text-sm text-muted" role="status">
          No matching sections.
        </p>
      ) : null}
      {view.lines.length > 0 ? (
        <div className="mt-6 grid gap-4">
          {view.lines.map((line) => (
            <article key={line.key} className="border-line bg-paper rounded-2xl border px-5 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-semibold">{line.page}</h4>
                <p className="text-sm text-muted">{line.score}</p>
              </div>
              <p className="mt-3 text-sm leading-7 whitespace-pre-wrap">{line.text}</p>
            </article>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ConversationPanel({
  documentId,
  embedding,
  session,
  onSession,
}: {
  documentId: string;
  embedding: EmbeddingSummary | null;
  session: ConversationSession | null;
  onSession: Dispatch<SetStateAction<ConversationSession | null>>;
}) {
  const current = session?.documentId === documentId ? session : idleConversation(documentId);
  const ready = embeddingsAvailable(embedding);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    onSession((previous) => {
      const base = previous && previous.documentId === documentId ? previous : idleConversation(documentId);
      return { ...base, loading: true, error: null };
    });
    void apiRequest<{ items: ConversationSummary[]; total: number }>(`/api/documents/${documentId}/conversations?page=1&limit=20`).then((result) => {
      if (cancelled) return;
      if (!result.success) {
        onSession({ ...idleConversation(documentId), error: result.message });
        return;
      }
      onSession((previous) => showConversations(
        previous && previous.documentId === documentId ? previous : null,
        documentId,
        result.data.items,
      ));
    });
    return () => {
      cancelled = true;
    };
  }, [documentId, onSession, ready]);

  if (!ready) return null;

  async function startConversation() {
    const result = await postJson<ConversationSummary>(`/api/documents/${documentId}/conversations`, {});
    if (!result.success) {
      onSession({ ...current, error: result.message });
      return;
    }
    onSession(openConversation({ ...current, conversations: [result.data, ...current.conversations] }, documentId, result.data.id, []));
  }

  async function selectConversation(id: string) {
    const result = await apiRequest<{ conversation: ConversationSummary; messages: ConversationMessage[]; total: number }>(`/api/conversations/${id}?page=1&limit=20`);
    if (!result.success) {
      onSession({ ...current, error: result.message });
      return;
    }
    onSession(openConversation(current, documentId, id, result.data.messages));
  }

  async function submitQuestion() {
    const started = beginConversationSend(current, documentId, crypto.randomUUID());
    onSession(started.session);
    if (!started.ok || !started.session.activeId) return;
    const result = await postJson<{ user: ConversationMessage; assistant: ConversationMessage; conversation: ConversationSummary }>(
      `/api/conversations/${started.session.activeId}/messages`,
      { question: started.question, requestId: started.requestId },
    );
    if (!result.success) {
      onSession(recordFailedSend(failConversationSend(started.session, documentId, result.message), documentId));
      return;
    }
    const messages = [...current.messages.filter((message) => message.requestId !== started.requestId), result.data.user, result.data.assistant];
    const conversations = [result.data.conversation, ...current.conversations.filter((item) => item.id !== result.data.conversation.id)];
    onSession(completeConversationSend(started.session, documentId, messages, conversations));
  }

  async function removeConversation() {
    if (!current.activeId) return;
    const result = await apiRequest<null>(`/api/conversations/${current.activeId}`, { method: "DELETE" });
    if (!result.success) {
      onSession({ ...current, error: result.message, confirmDelete: false });
      return;
    }
    const conversations = current.conversations.filter((item) => item.id !== current.activeId);
    onSession({ ...idleConversation(documentId), conversations });
  }

  return (
    <div className="mt-10">
      <h3 className="font-display text-2xl tracking-tight">Conversation</h3>
      <p className="mt-3 max-w-2xl text-sm leading-6 text-muted">
        Questions are saved with this document. Each answer is checked against the document sections retrieved for that question.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={() => void startConversation()} className="inline-flex h-10 items-center rounded-full bg-teal px-4 text-sm font-medium text-paper">
          New conversation
        </button>
        {current.conversations.map((item) => (
          <button key={item.id} type="button" onClick={() => void selectConversation(item.id)} className="border-line inline-flex h-10 items-center rounded-full border px-4 text-sm">
            {item.title}
          </button>
        ))}
      </div>
      {current.loading ? (
        <p className="mt-4 text-sm text-muted" role="status">Loading conversations…</p>
      ) : null}
      {current.conversations.length === 0 && !current.activeId && !current.loading ? (
        <p className="mt-4 text-sm text-muted">No conversations yet.</p>
      ) : null}
      {current.messages.map((message) => {
        const body = conversationMessageBody(message);
        return (
          <article key={message.id} className="border-line bg-paper mt-4 max-w-2xl rounded-2xl border px-5 py-4">
            <h4 className="text-sm font-semibold">{message.role === "user" ? "You" : "DocsLens"}</h4>
            <p className="mt-3 text-sm leading-7 whitespace-pre-wrap" role={body.alert ? "alert" : undefined}>{body.text}</p>
            {body.showCitations ? message.citations.map((citation) => (
              <a key={citation.chunkId} href={`#document-page-${citation.pageNumber}`} className="mt-3 block text-sm text-teal">
                Page {citation.pageNumber}: {citation.excerpt}
              </a>
            )) : null}
          </article>
        );
      })}
      {current.activeId ? (
        <form className="mt-4 max-w-2xl" onSubmit={(event) => { event.preventDefault(); void submitQuestion(); }}>
          <label className="flex flex-col gap-2 text-sm font-medium" htmlFor={`conversation-${documentId}`}>
            Question
            <input
              id={`conversation-${documentId}`}
              value={current.draft}
              maxLength={2000}
              placeholder="Ask a follow-up about this document"
              onChange={(event) => onSession(updateConversationDraft(current, documentId, event.target.value))}
              className={searchFieldClass}
            />
          </label>
          <button type="submit" disabled={current.sending} className="mt-4 inline-flex h-11 items-center justify-center rounded-full bg-teal px-5 text-sm font-medium text-paper disabled:opacity-60">
            {current.sending ? "Thinking…" : "Ask"}
          </button>
        </form>
      ) : null}
      {current.error ? <p className="mt-4 text-sm text-ink" role="alert">{current.error}</p> : null}
      {current.activeId && !current.confirmDelete ? (
        <button type="button" onClick={() => onSession(requestConversationDelete(current, documentId))} className="mt-4 text-sm text-ink underline">
          Delete conversation
        </button>
      ) : null}
      {current.confirmDelete ? (
        <div className="mt-4 flex gap-3">
          <button type="button" onClick={() => void removeConversation()} className="text-sm font-medium text-ink underline">Confirm delete</button>
          <button type="button" onClick={() => onSession(cancelConversationDelete(current, documentId))} className="text-sm text-muted">Cancel</button>
        </div>
      ) : null}
    </div>
  );
}

function canPrepare(document: LibraryDocument): boolean {
  if (document.chunking?.status === "processing" || document.chunking?.status === "ready") return false;
  if (document.status === "ready") return true;
  return document.status === "ocr_required" && (document.processing?.pagesWithText ?? 0) > 0;
}

function Sections({
  document,
  chunks,
  chunkPage,
  preparing,
  chunkError,
  onPrepare,
  onChunkPage,
}: {
  document: LibraryDocument;
  chunks: TextChunkList | null;
  chunkPage: number;
  preparing: boolean;
  chunkError: string | null;
  onPrepare: () => void;
  onChunkPage: (page: number) => void;
}) {
  const chunking = document.chunking;
  const showButton = canPrepare(document) || chunking?.status === "failed";
  const groups = groupChunks(chunks?.chunks ?? []);
  const total = Math.max(1, Math.ceil((chunks?.total ?? 0) / (chunks?.limit ?? 20)));

  return (
    <div className="mt-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-display text-2xl tracking-tight">Sections</h3>
        {chunking?.status === "ready" ? (
          <p className="text-sm text-muted">{chunking.chunkCount} sections</p>
        ) : null}
      </div>
      {chunking?.status === "processing" || preparing ? (
        <p className="mt-4 text-sm text-muted" role="status">
          Preparing sections…
        </p>
      ) : null}
      {showButton && !preparing ? (
        <button
          type="button"
          onClick={onPrepare}
          className="mt-4 inline-flex h-11 items-center justify-center rounded-full bg-teal px-5 text-sm font-medium text-paper"
        >
          {chunking?.status === "failed" ? "Try again" : "Prepare sections"}
        </button>
      ) : null}
      {chunkError ? (
        <p className="mt-4 text-sm text-ink" role="alert">
          {chunkError}
        </p>
      ) : null}
      {chunking?.message && chunking.status !== "failed" ? (
        <p className="mt-4 max-w-2xl text-sm leading-6 text-muted">{chunking.message}</p>
      ) : null}
      {groups.length > 0 ? (
        <div className="mt-6 grid gap-4">
          {groups.map((group) => (
            <article key={group.pageNumber} className="border-line bg-paper rounded-2xl border px-5 py-4">
              <h4 className="text-sm font-semibold">Page {group.pageNumber}</h4>
              <div className="mt-3 grid gap-3">
                {group.chunks.map((chunk) => (
                  <p key={`${chunk.pageNumber}-${chunk.chunkIndex}`} className="text-sm leading-7 whitespace-pre-wrap">
                    {chunk.text}
                  </p>
                ))}
              </div>
            </article>
          ))}
        </div>
      ) : null}
      {chunks && total > 1 ? (
        <div className="mt-6 flex items-center justify-between text-sm">
          <button
            type="button"
            disabled={chunkPage <= 1}
            onClick={() => onChunkPage(Math.max(1, chunkPage - 1))}
            className="text-teal disabled:opacity-40"
          >
            Earlier sections
          </button>
          <button
            type="button"
            disabled={chunkPage >= total}
            onClick={() => onChunkPage(chunkPage + 1)}
            className="text-teal disabled:opacity-40"
          >
            Later sections
          </button>
        </div>
      ) : null}
    </div>
  );
}

function groupChunks(chunks: TextChunk[]): { pageNumber: number; chunks: TextChunk[] }[] {
  const groups: { pageNumber: number; chunks: TextChunk[] }[] = [];
  for (const chunk of chunks) {
    const current = groups[groups.length - 1];
    if (!current || current.pageNumber !== chunk.pageNumber) {
      groups.push({ pageNumber: chunk.pageNumber, chunks: [chunk] });
      continue;
    }
    current.chunks.push(chunk);
  }
  return groups;
}
