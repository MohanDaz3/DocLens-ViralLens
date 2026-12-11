"use client";

import { useEffect, useRef, useState } from "react";
import { apiRequest, uploadPdf } from "@/lib/api";
import { DocumentDetail } from "@/components/library/DocumentDetail";
import {
  documentStatusLabel,
  formatFileSize,
  formatUploadDate,
  type DocumentPage,
  type LibraryDocument,
} from "@/lib/documents";

export function DocumentLibrary() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [documents, setDocuments] = useState<LibraryDocument[] | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [limit, setLimit] = useState(20);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [pendingDelete, setPendingDelete] = useState<LibraryDocument | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [reading, setReading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void apiRequest<DocumentPage>(`/api/documents?page=${page}&limit=20`).then((result) => {
      if (cancelled) return;
      if (!result.success) {
        setDocuments([]);
        setLoadFailed(true);
        setError(result.message);
        return;
      }
      setDocuments(result.data.documents);
      setTotal(result.data.total);
      setLimit(result.data.limit);
      setLoadFailed(false);
      setError(null);
    });
    return () => {
      cancelled = true;
    };
  }, [page]);

  async function refresh(nextPage = page) {
    const result = await apiRequest<DocumentPage>(`/api/documents?page=${nextPage}&limit=20`);
    if (!result.success) {
      setError(result.message);
      return;
    }
    setDocuments(result.data.documents);
    setTotal(result.data.total);
    setLimit(result.data.limit);
    setPage(result.data.page);
    setLoadFailed(false);
    setError(null);
  }

  async function onFile(file: File | undefined) {
    setMessage(null);
    setError(null);
    if (!file) return;
    if (file.size === 0) {
      setError("The PDF is empty.");
      return;
    }
    const looksLikePdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
    if (!looksLikePdf) {
      setError("Only PDF files can be uploaded.");
      return;
    }

    setUploading(true);
    setProgress(0);
    const result = await uploadPdf<{ document: LibraryDocument }>("/api/documents", file, setProgress);
    setUploading(false);
    if (inputRef.current) inputRef.current.value = "";
    if (!result.success) {
      setError(result.message);
      return;
    }
    setMessage(`Added ${result.data.document.originalName}.`);
    setReading(true);
    const processed = await apiRequest<{ document: LibraryDocument }>(
      `/api/documents/${result.data.document.id}/process`,
      { method: "POST" },
    );
    setReading(false);
    if (!processed.success) {
      setError(processed.message);
      await refresh(1);
      return;
    }
    const outcome = processed.data.document;
    if (outcome.status === "failed") {
      setError(outcome.processing?.message ?? "This PDF could not be read.");
    } else if (outcome.processing?.message) {
      setMessage(outcome.processing.message);
    } else {
      setMessage(`Added ${outcome.originalName}.`);
    }
    await refresh(1);
  }

  async function readDocument(document: LibraryDocument) {
    setMessage(null);
    setError(null);
    setReading(true);
    const processed = await apiRequest<{ document: LibraryDocument }>(`/api/documents/${document.id}/process`, {
      method: "POST",
    });
    setReading(false);
    if (!processed.success) {
      setError(processed.message);
      await refresh();
      return;
    }
    const outcome = processed.data.document;
    if (outcome.status === "failed") {
      setError(outcome.processing?.message ?? "This PDF could not be read.");
    } else if (outcome.processing?.message) {
      setMessage(outcome.processing.message);
    } else {
      setMessage(`${outcome.originalName} is ready.`);
    }
    await refresh();
  }

  async function confirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    const result = await apiRequest<{ document: LibraryDocument }>(`/api/documents/${pendingDelete.id}`, {
      method: "DELETE",
    });
    setDeleting(false);
    if (!result.success) {
      setError(result.message);
      return;
    }
    setMessage(`Deleted ${pendingDelete.originalName}.`);
    if (selectedId === pendingDelete.id) setSelectedId(null);
    setPendingDelete(null);
    const nextPage = documents?.length === 1 && page > 1 ? page - 1 : page;
    await refresh(nextPage);
  }

  const totalPages = Math.max(1, Math.ceil(total / limit));
  const ready = documents !== null;

  return (
    <section className="mt-12">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-3xl tracking-tight">Your documents</h2>
          <p className="mt-2 text-sm text-muted">PDFs stay in your account.</p>
        </div>
        <div>
          <input
            ref={inputRef}
            type="file"
            accept="application/pdf,.pdf"
            className="sr-only"
            onChange={(event) => {
              void onFile(event.target.files?.[0]);
            }}
          />
          <button
            type="button"
            disabled={uploading || reading}
            onClick={() => inputRef.current?.click()}
            className="bg-teal text-paper rounded-full px-5 py-2.5 text-sm font-medium disabled:opacity-60"
          >
            Upload a document
          </button>
        </div>
      </div>

      {uploading ? (
        <div className="mt-6" aria-live="polite">
          <p className="text-sm text-muted">Uploading… {Math.round(progress * 100)}%</p>
          <div className="bg-beige mt-2 h-1 overflow-hidden rounded-full">
            <div className="bg-teal h-full" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        </div>
      ) : null}

      {reading ? (
        <p className="mt-6 text-sm text-muted" aria-live="polite">
          Reading the PDF…
        </p>
      ) : null}

      {message ? (
        <p className="mt-6 text-sm text-teal" role="status">
          {message}
        </p>
      ) : null}
      {error ? (
        <p className="mt-6 text-sm text-ink" role="alert">
          {error}
        </p>
      ) : null}

      {!ready ? <p className="mt-10 text-sm text-muted">Loading your library.</p> : null}

      {selectedId ? (
        <DocumentDetail
          documentId={selectedId}
          onBack={() => {
            setSelectedId(null);
          }}
        />
      ) : null}

      {!selectedId && ready && documents.length === 0 && !loadFailed ? (
        <div className="border-line bg-paper mt-10 rounded-2xl border px-8 py-14 text-center">
          <h3 className="font-display text-3xl tracking-tight">Your library is ready.</h3>
          <p className="mx-auto mt-4 max-w-md text-base leading-7 text-muted">
            Upload your first PDF and start discovering what&apos;s inside.
          </p>
          <button
            type="button"
            disabled={uploading || reading}
            onClick={() => inputRef.current?.click()}
            className="bg-teal text-paper mt-8 rounded-full px-5 py-2.5 text-sm font-medium disabled:opacity-60"
          >
            Upload a document
          </button>
        </div>
      ) : null}

      {!selectedId && ready && documents.length > 0 ? (
        <ul className="mt-8 grid gap-4">
          {documents.map((document) => (
            <li key={document.id} className="border-line bg-paper rounded-2xl border px-5 py-4">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <h3 className="text-base font-semibold break-words">{document.originalName}</h3>
                  <p className="mt-2 text-sm text-muted">
                    {formatFileSize(document.size)}
                    {document.pageCount ? ` · ${document.pageCount} ${document.pageCount === 1 ? "page" : "pages"}` : ""} · {formatUploadDate(document.createdAt)} ·{" "}
                    {documentStatusLabel(document.status)}
                  </p>
                  {document.processing?.message ? (
                    <p className="mt-2 max-w-xl text-sm leading-6 text-ink">{document.processing.message}</p>
                  ) : null}
                </div>
                {pendingDelete?.id === document.id ? (
                  <div className="flex items-center gap-3">
                    <p className="text-sm">Delete this document?</p>
                    <button
                      type="button"
                      onClick={() => setPendingDelete(null)}
                      className="text-sm text-muted"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => {
                        void confirmDelete();
                      }}
                      className="text-sm font-medium text-teal"
                    >
                      {deleting ? "Deleting…" : "Delete"}
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-4">
                    {document.status === "ready" || document.status === "ocr_required" ? (
                      <button
                        type="button"
                        onClick={() => {
                          setError(null);
                          setSelectedId(document.id);
                        }}
                        className="text-sm font-medium text-teal"
                      >
                        View text
                      </button>
                    ) : null}
                    {document.status === "uploaded" || document.status === "failed" ? (
                      <button
                        type="button"
                        disabled={reading}
                        onClick={() => {
                          void readDocument(document);
                        }}
                        className="text-sm font-medium text-teal disabled:opacity-40"
                      >
                        Read text
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setPendingDelete(document);
                      }}
                      className="text-sm font-medium text-teal"
                    >
                      Delete
                    </button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {!selectedId && ready && totalPages > 1 ? (
        <div className="mt-6 flex items-center justify-between text-sm">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((current) => Math.max(1, current - 1))}
            className="text-teal disabled:opacity-40"
          >
            Newer
          </button>
          <p className="text-muted">
            Page {page} of {totalPages}
          </p>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => setPage((current) => current + 1)}
            className="text-teal disabled:opacity-40"
          >
            Older
          </button>
        </div>
      ) : null}
    </section>
  );
}
