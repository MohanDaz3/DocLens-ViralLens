"use client";

import { useEffect, useRef, useState } from "react";
import { apiRequest, postJson, uploadPdf } from "@/lib/api";
import {
  beginConversationSend,
  completeConversationSend,
  conversationMessageBody,
  failConversationSend,
  idleConversation,
  openConversation,
  recordFailedSend,
  showConversations,
  updateConversationDraft,
  type ConversationMessage,
  type ConversationSession,
  type ConversationSummary,
} from "@/lib/conversation";
import {
  formatUploadDate,
  type DocumentPage,
  type LibraryDocument,
  type ProcessingJobView,
} from "@/lib/documents";
import {
  answerBlocks,
  canAskRetry,
  chatEnabled,
  composerAction,
  messageAlign,
  processingLabel,
  statusRefreshNeeded,
  suggestedQuestions,
  summaryView,
  uploadRejection,
} from "@/lib/workspace";

export function DocumentWorkspace() {
  const inputRef = useRef<HTMLInputElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const [documents, setDocuments] = useState<LibraryDocument[] | null>(null);
  const [jobs, setJobs] = useState<Record<string, ProcessingJobView>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [conversation, setConversation] = useState<ConversationSession | null>(null);

  const selected = documents?.find((document) => document.id === selectedId) ?? null;
  const selectedJob = selected ? jobs[selected.id] ?? null : null;
  const watching = documents?.some((document) => statusRefreshNeeded(document, jobs[document.id])) ?? false;
  const ready = chatEnabled(selected);
  const summary = summaryView(selected);

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      const [library, processing] = await Promise.all([
        apiRequest<DocumentPage>("/api/documents?page=1&limit=20"),
        apiRequest<{ jobs: ProcessingJobView[] }>("/api/documents/processing-jobs"),
      ]);
      if (cancelled) return;
      if (!library.success) {
        setDocuments((current) => current ?? []);
        setError(library.message);
        return;
      }
      setDocuments(library.data.documents);
      setSelectedId((current) => current ?? library.data.documents[0]?.id ?? null);
      if (processing.success) {
        setJobs(Object.fromEntries(processing.data.jobs.map((job) => [job.documentId, job])));
      }
    };
    void refresh();
    if (!watching) {
      return () => {
        cancelled = true;
      };
    }
    const timer = window.setInterval(() => {
      void refresh();
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [watching]);

  useEffect(() => {
    if (!selectedId || !ready) return;
    const documentId = selectedId;
    let cancelled = false;
    void apiRequest<{ items: ConversationSummary[] }>(`/api/documents/${documentId}/conversations?page=1&limit=20`).then((result) => {
      if (cancelled) return;
      if (!result.success) {
        setConversation({ ...idleConversation(documentId), error: result.message });
        return;
      }
      setConversation((current) => showConversations(current, documentId, result.data.items));
    });
    return () => {
      cancelled = true;
    };
  }, [ready, selectedId]);

  useEffect(() => {
    threadRef.current?.scrollTo({ top: threadRef.current.scrollHeight });
  }, [conversation?.messages, conversation?.sending]);

  async function retryJob(documentId: string) {
    const result = await postJson<{ job: ProcessingJobView }>(`/api/documents/${documentId}/processing-job/retry`, {});
    if (!result.success) {
      setError(result.message);
      return;
    }
    setJobs((current) => ({ ...current, [documentId]: result.data.job }));
  }

  async function onFile(file: File | undefined) {
    setError(null);
    if (!file) return;
    const rejected = uploadRejection(file);
    if (rejected) {
      setError(rejected);
      return;
    }
    setUploading(true);
    setProgress(0);
    const uploaded = await uploadPdf<{ document: LibraryDocument; job: ProcessingJobView | null }>("/api/documents", file, setProgress);
    setUploading(false);
    if (inputRef.current) inputRef.current.value = "";
    if (!uploaded.success) {
      setError(uploaded.message);
      return;
    }
    const document = uploaded.data.document;
    if (uploaded.data.job) setJobs((current) => ({ ...current, [document.id]: uploaded.data.job as ProcessingJobView }));
    setDocuments((current) => [document, ...(current ?? []).filter((item) => item.id !== document.id)]);
    setSelectedId(document.id);
    setConversation(null);
  }

  async function sendQuestion(question?: string) {
    if (!selected || !ready) return;
    let session = conversation && conversation.documentId === selected.id ? conversation : idleConversation(selected.id);
    if (question) session = updateConversationDraft(session, selected.id, question);
    if (!session.activeId) {
      const created = await postJson<ConversationSummary>(`/api/documents/${selected.id}/conversations`, {});
      if (!created.success) {
        setConversation({ ...session, error: created.message });
        return;
      }
      session = openConversation({ ...session, conversations: [created.data, ...session.conversations] }, selected.id, created.data.id, []);
    }
    const started = beginConversationSend(session, selected.id, crypto.randomUUID());
    setConversation(started.session);
    if (!started.ok || !started.session.activeId) return;
    const result = await postJson<{ user: ConversationMessage; assistant: ConversationMessage; conversation: ConversationSummary }>(
      `/api/conversations/${started.session.activeId}/messages`,
      { question: started.question, requestId: started.requestId },
    );
    if (!result.success) {
      setConversation(recordFailedSend(failConversationSend(started.session, selected.id, result.message), selected.id));
      return;
    }
    const messages = [...session.messages.filter((message) => message.requestId !== started.requestId), result.data.user, result.data.assistant];
    const conversations = [result.data.conversation, ...session.conversations.filter((item) => item.id !== result.data.conversation.id)];
    setConversation(completeConversationSend(started.session, selected.id, messages, conversations));
  }

  async function confirmDelete(document: LibraryDocument) {
    const result = await apiRequest(`/api/documents/${document.id}`, { method: "DELETE" });
    if (!result.success) {
      setError(result.message);
      return;
    }
    setPendingDelete(null);
    setDocuments((current) => (current ?? []).filter((item) => item.id !== document.id));
    if (selectedId === document.id) {
      setSelectedId(null);
      setConversation(null);
    }
  }

  const session = conversation && selected && conversation.documentId === selected.id ? conversation : selected ? idleConversation(selected.id) : null;

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      <aside className="border-line bg-paper flex max-h-[42vh] w-full shrink-0 flex-col border-b md:max-h-none md:w-[340px] md:border-r md:border-b-0">
        <div className="border-line border-b px-4 py-4">
          <p className="text-xs font-medium tracking-wide text-muted uppercase">Library</p>
          <button
            type="button"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              void onFile(event.dataTransfer.files[0]);
            }}
            className={`mt-3 w-full rounded-2xl border border-dashed px-3 py-3 text-left ${dragging ? "border-teal bg-ivory" : "border-line"}`}
          >
            <span className="block text-sm font-medium">Add a PDF</span>
            <span className="mt-1 block text-xs leading-5 text-muted">Drop a file here or browse. PDF only.</span>
          </button>
          <input
            ref={inputRef}
            type="file"
            accept="application/pdf,.pdf"
            className="sr-only"
            onChange={(event) => {
              void onFile(event.target.files?.[0]);
            }}
          />
          {uploading ? (
            <div className="mt-3" aria-live="polite">
              <p className="text-xs text-muted">Uploading… {Math.round(progress * 100)}%</p>
              <div className="bg-beige mt-1 h-1 overflow-hidden rounded-full">
                <div className="bg-teal h-full" style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
            </div>
          ) : null}
          {error ? <p className="mt-3 text-xs leading-5 text-ink" role="alert">{error}</p> : null}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {documents === null ? <p className="px-2 py-3 text-sm text-muted">Loading your library.</p> : null}
          {documents?.length === 0 ? <p className="px-2 py-3 text-sm text-muted">No documents yet.</p> : null}
          <ul className="grid gap-1">
            {documents?.map((document) => (
              <li key={document.id}>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedId(document.id);
                    setSummaryOpen(false);
                    setConversation(null);
                  }}
                  className={`flex w-full items-start gap-3 rounded-xl px-2 py-2 text-left ${selectedId === document.id ? "bg-ivory" : ""}`}
                >
                  <span className="bg-beige text-teal mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[10px] font-semibold">PDF</span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{document.originalName}</span>
                    <span className="mt-0.5 block text-xs text-muted">
                      {document.pageCount ? `${document.pageCount} pages · ` : ""}
                      {processingLabel(document, jobs[document.id])} · {formatUploadDate(document.createdAt)}
                    </span>
                  </span>
                </button>
                {pendingDelete === document.id ? (
                  <div className="flex items-center gap-3 px-2 pb-2 text-xs">
                    <span>Delete this document?</span>
                    <button type="button" onClick={() => setPendingDelete(null)} className="text-muted">Cancel</button>
                    <button type="button" onClick={() => void confirmDelete(document)} className="font-medium text-teal">Delete</button>
                  </div>
                ) : (
                  <button type="button" onClick={() => setPendingDelete(document.id)} className="px-2 pb-2 text-xs text-muted">Delete</button>
                )}
              </li>
            ))}
          </ul>
        </div>
        <div className="border-line max-h-56 overflow-y-auto border-t px-4 py-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-display text-lg tracking-tight">Summary</h2>
            {selected ? <span className="text-xs text-muted">{processingLabel(selected, selectedJob)}</span> : null}
          </div>
          {!selected ? <p className="mt-2 text-sm text-muted">Select a document to see its overview.</p> : null}
          {selected ? (
            <>
              <p className="mt-1 text-xs text-muted">{selected.pageCount ?? "—"} pages</p>
              {summary.pending ? <p className="mt-2 text-sm text-muted">Creating the document overview.</p> : null}
              {summary.failed ? <p className="mt-2 text-sm text-ink" role="alert">{selected.overview?.message ?? "The overview could not be created."}</p> : null}
              {!summary.body && !summary.pending && !summary.failed ? <p className="mt-2 text-sm text-muted">A summary has not been created for this document.</p> : null}
              {summary.body ? (
                <p className={`mt-2 text-sm leading-6 text-ink ${summary.expandable && !summaryOpen ? "line-clamp-3" : ""}`}>{summary.body}</p>
              ) : null}
              {summary.expandable ? (
                <button type="button" onClick={() => setSummaryOpen((open) => !open)} className="mt-2 text-xs font-medium text-teal">
                  {summaryOpen ? "Show less" : "Show more"}
                </button>
              ) : null}
              {selected && canAskRetry(selectedJob, summary.failed) ? (
                <button type="button" onClick={() => void retryJob(selected.id)} className="mt-2 block text-xs font-medium text-teal">
                  {selectedJob?.status === "retry_wait" ? "Retry now" : "Try again"}
                </button>
              ) : null}
              {summary.keywords.length > 0 ? (
                <ul className="mt-3 flex flex-wrap gap-2">
                  {summary.keywords.map((keyword) => (
                    <li key={keyword} className="bg-ivory text-ink rounded-full px-2.5 py-1 text-xs">{keyword}</li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : null}
        </div>
      </aside>
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="border-line flex items-center justify-between gap-4 border-b px-5 py-4">
          <div className="min-w-0">
            <h2 className="font-display truncate text-2xl tracking-tight">{selected?.originalName ?? "Choose a document"}</h2>
            <p className="mt-1 text-sm text-muted">
              {selected ? processingLabel(selected, selectedJob) : "Upload a PDF to start"}
              {session?.conversations.find((item) => item.id === session.activeId)?.title ? ` · ${session.conversations.find((item) => item.id === session.activeId)?.title}` : ""}
            </p>
          </div>
          <button
            type="button"
            disabled={!ready}
            onClick={() => {
              if (!selected) return;
              void postJson<ConversationSummary>(`/api/documents/${selected.id}/conversations`, {}).then((result) => {
                if (!result.success) {
                  setError(result.message);
                  return;
                }
                const base = session ?? idleConversation(selected.id);
                setConversation(openConversation({ ...base, conversations: [result.data, ...base.conversations] }, selected.id, result.data.id, []));
              });
            }}
            className="bg-teal text-paper shrink-0 rounded-full px-4 py-2 text-sm font-medium disabled:opacity-40"
          >
            New conversation
          </button>
        </header>
        <div ref={threadRef} className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
          {!selected ? <p className="text-sm text-muted">Your questions and cited answers will appear here.</p> : null}
          {selected && !ready ? (
            <p className="text-sm leading-6 text-muted" role="status">
              {selected.status === "ocr_required"
                ? "This PDF needs OCR before it can be used for questions."
                : `${processingLabel(selected, selectedJob)}. Questions open when the document is ready.`}
            </p>
          ) : null}
          {ready && session && session.messages.length === 0 && !session.sending ? (
            <div>
              <p className="text-sm text-muted">Ask a question about this document.</p>
              <div className="mt-4 flex flex-wrap gap-2">
                {suggestedQuestions().map((question) => (
                  <button key={question} type="button" onClick={() => void sendQuestion(question)} className="border-line rounded-full border px-3 py-1.5 text-sm">
                    {question}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <div className="grid gap-3">
            {session?.messages.map((message) => {
              const body = conversationMessageBody(message);
              const align = messageAlign(message.role);
              return (
                <article key={message.id} className={`max-w-[42rem] ${align === "end" ? "ml-auto" : ""}`}>
                  <div className={`rounded-2xl px-4 py-3 ${align === "end" ? "bg-teal text-paper" : "border-line bg-paper border"}`}>
                    {body.alert || message.role === "user" ? (
                      <p className="text-sm leading-6 whitespace-pre-wrap" role={body.alert ? "alert" : undefined}>{body.text}</p>
                    ) : (
                      <div className="grid gap-2 text-sm leading-6">
                        {answerBlocks(body.text).map((block, index) => block.kind === "item" ? (
                          <p key={index} className="pl-4">• {block.text}</p>
                        ) : (
                          <p key={index}>{block.text}</p>
                        ))}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
          {session?.sending ? <p className="mt-3 text-sm text-muted" role="status">Thinking…</p> : null}
          {session?.error ? <p className="mt-3 text-sm text-ink" role="alert">{session.error}</p> : null}
        </div>
        <form
          className="border-line border-t px-5 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            void sendQuestion();
          }}
        >
          <label className="sr-only" htmlFor="document-question">Question</label>
          <div className="border-line bg-paper flex items-end gap-3 rounded-2xl border px-3 py-2">
            <textarea
              id="document-question"
              rows={2}
              value={session?.draft ?? ""}
              disabled={!ready || Boolean(session?.sending)}
              maxLength={2000}
              placeholder={ready ? "Ask about this document" : "Waiting until the document is ready"}
              onChange={(event) => selected && setConversation(updateConversationDraft(session, selected.id, event.target.value))}
              onKeyDown={(event) => {
                if (composerAction(event.key, event.shiftKey) !== "send") return;
                event.preventDefault();
                void sendQuestion();
              }}
              className="max-h-32 min-h-12 flex-1 resize-none bg-transparent py-2 text-sm outline-none disabled:opacity-60"
            />
            <button type="submit" disabled={!ready || Boolean(session?.sending)} className="bg-teal text-paper mb-1 rounded-full px-4 py-2 text-sm font-medium disabled:opacity-40">
              {session?.sending ? "Asking…" : "Ask"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
