import type { LibraryDocument, ProcessingJobView } from "@/lib/documents";

export const MAX_PDF_BYTES = 20 * 1024 * 1024;
const VERCEL_PDF_BYTES = 4 * 1024 * 1024;

export function maxPdfBytes(apiUrl = process.env.NEXT_PUBLIC_API_URL ?? ""): number {
  return apiUrl.startsWith("https://") ? VERCEL_PDF_BYTES : MAX_PDF_BYTES;
}

export type AnswerBlock = { kind: "paragraph" | "item"; text: string };

export function workspaceColumns(width: number): "split" | "stacked" {
  return width >= 768 ? "split" : "stacked";
}

export function uploadRejection(
  file: { name: string; type: string; size: number },
  apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "",
): string | null {
  if (file.size <= 0) return "The PDF is empty.";
  const looksLikePdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
  if (!looksLikePdf) return "Only PDF files can be uploaded.";
  if (file.size > maxPdfBytes(apiUrl)) return "This PDF is larger than the upload limit.";
  return null;
}

export function chatEnabled(document: LibraryDocument | null): boolean {
  return document?.status === "ready" && document.embedding?.status === "ready";
}

const PERMANENT_FAILURES = new Set(["resource_exhausted", "ocr_required", "invalid_pdf", "document_deleted", "ownership_invalid"]);

export function canAskRetry(job: ProcessingJobView | null, overviewFailed: boolean): boolean {
  if (job?.status === "retry_wait") return true;
  if (job?.status === "failed") return !PERMANENT_FAILURES.has(job.failureCategory ?? "");
  return overviewFailed;
}

export function statusRefreshNeeded(document: LibraryDocument, job?: ProcessingJobView | null): boolean {
  if (job?.status === "queued" || job?.status === "processing" || job?.status === "retry_wait") return true;
  if (document.status === "ocr_required" || document.status === "failed") return false;
  if (document.chunking?.status === "failed" || document.embedding?.status === "failed") return false;
  if (chatEnabled(document) && document.overview?.status !== "processing") return false;
  return true;
}

export function processingLabel(document: LibraryDocument, job?: ProcessingJobView | null): string {
  if (job?.status === "retry_wait") return "Retry scheduled";
  if (job?.status === "failed" || job?.status === "cancelled") return "Processing failed";
  if (job?.stage === "overview" && job.status !== "completed") return "Preparing overview";
  if (job?.status === "queued") return "Waiting to process";
  if (job?.stage === "extract" || (job?.status === "processing" && job.stage === "extract")) return "Extracting text";
  if (job?.stage === "chunk") return "Creating chunks";
  if (job?.stage === "embed") return "Generating embeddings";
  if (chatEnabled(document) && document.overview?.status !== "processing") return "Ready";
  if (document.status === "ocr_required") return "OCR required";
  if (document.status === "failed" || document.chunking?.status === "failed" || document.embedding?.status === "failed") return "Processing failed";
  if (document.status === "uploaded") return "Waiting to process";
  if (document.status === "processing") return "Extracting text";
  if (document.chunking?.status !== "ready") return "Creating chunks";
  if (document.embedding?.status !== "ready") return "Generating embeddings";
  return "Preparing overview";
}

export function summaryView(document: LibraryDocument | null): {
  body: string | null;
  keywords: string[];
  expandable: boolean;
  pending: boolean;
  failed: boolean;
  retry: boolean;
} {
  const overview = document?.overview;
  const body = overview?.status === "ready" ? overview.summary : null;
  return {
    body,
    keywords: overview?.keywords ?? [],
    expandable: (body?.length ?? 0) > 180,
    pending: overview?.status === "processing" || overview?.status === "pending",
    failed: overview?.status === "failed",
    retry: overview?.status === "failed" || (chatEnabled(document) && !overview),
  };
}

export function messageAlign(role: "user" | "assistant"): "end" | "start" {
  return role === "user" ? "end" : "start";
}

export function citationHref(pageNumber: number): string {
  return `#document-page-${pageNumber}`;
}

export function composerAction(key: string, shiftKey: boolean): "send" | "break" | "none" {
  if (key !== "Enter") return "none";
  return shiftKey ? "break" : "send";
}

export function answerBlocks(text: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  for (const paragraph of text.split(/\n{2,}/)) {
    const lines = paragraph.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
    if (lines.length === 0) continue;
    if (lines.every((line) => /^[-*]\s+/.test(line))) {
      for (const line of lines) blocks.push({ kind: "item", text: line.replace(/^[-*]\s+/, "") });
      continue;
    }
    blocks.push({ kind: "paragraph", text: lines.join(" ") });
  }
  return blocks;
}

export function suggestedQuestions(): string[] {
  return [
    "What are the main requirements?",
    "Which limits or deadlines are stated?",
    "What is explicitly excluded?",
  ];
}
