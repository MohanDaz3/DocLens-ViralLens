import { GenerationError } from "../../services/generation/generation-provider";
import { HttpError } from "../../utils/http-error";
import {
  boundOverviewText,
  extractKeywords,
  failedOverview,
  readyOverview,
  summarizeDocumentText,
} from "./document-overview";
import type { DocumentOverview, PublicDocument } from "./documents.types";
import type { GenerationProvider } from "../../services/generation/generation-provider";

export type PipelineAction = "extract" | "chunk" | "embed" | "overview" | "stop";

export type PipelineDeps = {
  load(documentId: string): Promise<PublicDocument | null>;
  extract(documentId: string): Promise<PublicDocument>;
  chunk(documentId: string): Promise<PublicDocument>;
  embed(documentId: string): Promise<{ document: PublicDocument }>;
  pages(documentId: string): Promise<{ text: string }[]>;
  claimOverview(documentId: string): Promise<"claimed" | "ready" | "busy" | "missing">;
  saveOverview(documentId: string, overview: DocumentOverview): Promise<PublicDocument | null>;
  generator: GenerationProvider;
};

export type PipelineResult = {
  document: PublicDocument;
  action: PipelineAction;
  continue: boolean;
  chatReady: boolean;
  halted: "quota" | "conflict" | null;
};

export function chatReady(document: PublicDocument): boolean {
  return document.status === "ready" && document.embedding?.status === "ready";
}

export function nextPipelineAction(document: PublicDocument, retry: boolean): PipelineAction {
  if (document.status === "processing" || document.chunking?.status === "processing" || document.embedding?.status === "processing" || document.overview?.status === "processing") {
    return "stop";
  }
  if (document.status === "uploaded") return "extract";
  if (document.status === "failed") return retry ? "extract" : "stop";
  if (document.status === "ocr_required" || document.status !== "ready") return "stop";
  if (document.chunking?.status !== "ready") {
    return document.chunking?.status === "failed" && !retry ? "stop" : "chunk";
  }
  if (document.embedding?.status !== "ready") {
    return document.embedding?.status === "failed" && !retry ? "stop" : "embed";
  }
  if (document.overview?.status === "ready") return "stop";
  if (document.overview?.status === "failed" && !retry) return "stop";
  return "overview";
}

export function workspaceStage(document: PublicDocument): string {
  if (chatReady(document) && document.overview?.status !== "processing") return "Ready";
  if (document.status === "ocr_required") return "OCR required";
  if (document.status === "failed" || document.chunking?.status === "failed" || document.embedding?.status === "failed") return "Failed";
  if (document.status === "uploaded") return "Uploading";
  if (document.status === "processing") return "Extracting text";
  if (document.chunking?.status !== "ready") return "Preparing chunks";
  if (document.embedding?.status !== "ready") return "Generating embeddings";
  return "Creating document overview";
}

// One authenticated request advances one persisted stage. The caller repeats it.
// Nothing is queued in memory, and a completed stage is not run again.
export async function prepareOwnedDocument(
  ownerId: string,
  documentId: string,
  findOwned: (ownerId: string, documentId: string) => Promise<unknown>,
  deps: PipelineDeps,
  retry = false,
): Promise<PipelineResult> {
  const owned = await findOwned(ownerId, documentId);
  if (!owned) throw new HttpError(404, "Document not found.");
  return advanceDocument(documentId, deps, retry);
}

export async function advanceDocument(documentId: string, deps: PipelineDeps, retry = false): Promise<PipelineResult> {
  const current = await deps.load(documentId);
  if (!current) throw new HttpError(404, "Document not found.");
  const action = nextPipelineAction(current, retry);
  if (action === "stop") return finish(current, action);
  try {
    if (action === "extract") return finish(await deps.extract(documentId), action);
    if (action === "chunk") return finish(await deps.chunk(documentId), action);
    if (action === "embed") return finish((await deps.embed(documentId)).document, action);
    return finish(await writeOverview(documentId, current, deps), action);
  } catch (error: unknown) {
    if (error instanceof HttpError && (error.statusCode === 409 || error.statusCode === 429)) {
      const latest = await deps.load(documentId);
      return { ...finish(latest ?? current, "stop"), halted: error.statusCode === 429 ? "quota" : "conflict" };
    }
    throw error;
  }
}

async function writeOverview(documentId: string, current: PublicDocument, deps: PipelineDeps): Promise<PublicDocument> {
  const text = boundOverviewText(await deps.pages(documentId));
  const keywords = extractKeywords(text);
  if (!text) {
    const saved = await deps.saveOverview(documentId, failedOverview(keywords, "empty"));
    return saved ?? { ...current, overview: failedOverview(keywords, "empty") };
  }
  const claim = await deps.claimOverview(documentId);
  if (claim === "missing") throw new HttpError(404, "Document not found.");
  if (claim !== "claimed") {
    const latest = await deps.load(documentId);
    return latest ?? current;
  }
  try {
    const summary = await summarizeDocumentText(text, documentId, deps.generator);
    const saved = await deps.saveOverview(documentId, readyOverview(summary, keywords));
    return saved ?? { ...current, overview: readyOverview(summary, keywords) };
  } catch (error: unknown) {
    const category = error instanceof GenerationError ? error.category : "unknown";
    const overview = failedOverview(keywords, category);
    const saved = await deps.saveOverview(documentId, overview);
    return saved ?? { ...current, overview };
  }
}

function finish(document: PublicDocument, action: PipelineAction): PipelineResult {
  const follow = nextPipelineAction(document, false);
  return {
    document,
    action,
    continue: action !== "stop" && follow !== "stop",
    chatReady: chatReady(document),
    halted: null,
  };
}
