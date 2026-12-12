import { INSUFFICIENT_ANSWER } from "../../services/generation/generation.types";
import { HttpError } from "../../utils/http-error";
import type { DocumentStore } from "../documents/documents.store";
import { answerDocumentQuestion, type QaDeps } from "../qa/qa.service";
import { CLARIFICATION, DOCUMENT_GAP, numbersSupported, standaloneRetrievalQuery } from "./conversation.context";
import type { ConversationRecord, ConversationStore, MessageRecord, StoredCitation } from "./conversation.types";

export type ConversationDeps = {
  documents: Pick<DocumentStore, "findOwned">;
  conversations: ConversationStore;
  qa: QaDeps;
  historyTurns: number;
  staleMs: number;
  maxQuestionChars: number;
  now: () => Date;
};

const DEFAULT_TITLE = "New conversation";

export async function createConversation(
  input: { ownerId: string; documentId: string; title: string | null },
  deps: ConversationDeps,
): Promise<ConversationRecord> {
  const document = await deps.documents.findOwned(input.ownerId, input.documentId);
  if (!document) throw new HttpError(404, "Document not found.");
  return deps.conversations.create({
    ownerId: input.ownerId,
    documentId: input.documentId,
    title: input.title ?? DEFAULT_TITLE,
    lastMessageAt: deps.now(),
  });
}

export async function listConversations(
  input: { ownerId: string; documentId: string; page: number; limit: number },
  deps: ConversationDeps,
): Promise<{ items: ConversationRecord[]; total: number }> {
  const document = await deps.documents.findOwned(input.ownerId, input.documentId);
  if (!document) throw new HttpError(404, "Document not found.");
  return deps.conversations.list(input.ownerId, input.documentId, input.page, input.limit);
}

export async function getConversation(
  input: { ownerId: string; conversationId: string; page: number; limit: number },
  deps: ConversationDeps,
): Promise<{ conversation: ConversationRecord; messages: MessageRecord[]; total: number }> {
  const conversation = await requireConversation(input.ownerId, input.conversationId, deps);
  const page = await deps.conversations.listMessages(conversation.id, input.page, input.limit);
  return { conversation, messages: page.items, total: page.total };
}

export async function deleteConversation(
  input: { ownerId: string; conversationId: string },
  deps: ConversationDeps,
): Promise<void> {
  const removed = await deps.conversations.removeOwned(input.ownerId, input.conversationId);
  if (!removed) throw new HttpError(404, "Conversation not found.");
  await deps.conversations.deleteMessages(input.conversationId);
}

export async function submitConversationMessage(
  input: { ownerId: string; conversationId: string; question: string; requestId: string },
  deps: ConversationDeps,
): Promise<{ conversation: ConversationRecord; user: MessageRecord; assistant: MessageRecord }> {
  const conversation = await requireConversation(input.ownerId, input.conversationId, deps);
  const now = deps.now();
  const staleBefore = new Date(now.getTime() - deps.staleMs);
  await deps.conversations.failStalePending(conversation.id, staleBefore);
  const existing = await deps.conversations.findByRequest(conversation.id, input.requestId);
  const existingUser = existing.find((message) => message.role === "user");
  const existingAssistant = existing.find((message) => message.role === "assistant");
  if (existingUser && existingUser.content !== input.question.trim()) {
    throw new HttpError(409, "That request was already submitted with a different question.");
  }
  if (existingAssistant?.status === "completed") {
    if (!existingUser) throw new HttpError(409, "That request is already recorded.");
    return { conversation, user: existingUser, assistant: existingAssistant };
  }
  if (existingAssistant?.status === "pending") {
    throw new HttpError(409, "A question is already being answered in this conversation.");
  }
  const pending = await deps.conversations.findFreshPending(conversation.id, staleBefore);
  if (pending && pending.requestId !== input.requestId) {
    throw new HttpError(409, "A question is already being answered in this conversation.");
  }

  const user = existingUser ?? await insertMessage(deps, {
    conversationId: conversation.id,
    ownerId: conversation.ownerId,
    documentId: conversation.documentId,
    role: "user",
    content: input.question,
    citations: [],
    requestId: input.requestId,
    status: "completed",
    insufficientContext: false,
    clarification: false,
    failureCategory: null,
    createdAt: now,
  });
  const assistant = existingAssistant ?? await insertMessage(deps, {
    conversationId: conversation.id,
    ownerId: conversation.ownerId,
    documentId: conversation.documentId,
    role: "assistant",
    content: "",
    citations: [],
    requestId: input.requestId,
    status: "pending",
    insufficientContext: false,
    clarification: false,
    failureCategory: null,
    createdAt: new Date(now.getTime() + 1),
  });

  const history = await recentHistory(conversation.id, input.requestId, deps);
  const priorQuestions = history.filter((message) => message.role === "user").map((message) => message.content);
  const resolved = standaloneRetrievalQuery(input.question, priorQuestions);
  let claim = assistant;
  if (assistant.status === "failed") {
    const pending = await claimMessage(deps, assistant.id, conversation.id, {
      status: "pending",
      content: "",
      citations: [],
      insufficientContext: false,
      clarification: false,
      failureCategory: null,
    }, { status: "failed" });
    if (!pending) throw new HttpError(409, "A question is already being answered in this conversation.");
    claim = pending;
  }
  if (resolved.ambiguous) {
    return requireFinish(await finish(conversation, user, claim, {
      content: CLARIFICATION,
      citations: [],
      insufficientContext: false,
      clarification: true,
      failureCategory: null,
    }, deps, input.question), deps, input.ownerId);
  }

  try {
    const answered = await answerDocumentQuestion({
      ownerId: input.ownerId,
      documentId: conversation.documentId,
      question: input.question,
      retrievalQuery: resolved.query,
      history: history.map((message) => ({ role: message.role, content: message.content.slice(0, 500) })),
    }, deps.qa);
    if (answered.clarification) {
      return requireFinish(await finish(conversation, user, claim, {
        content: answered.answer,
        citations: [],
        insufficientContext: false,
        clarification: true,
        failureCategory: null,
      }, deps, input.question), deps, input.ownerId);
    }
    const grounded = presentAnswer(answered.answer, answered.insufficientContext, answered.sources, input.question);
    return requireFinish(await finish(conversation, user, claim, {
      content: grounded.content,
      citations: grounded.citations,
      insufficientContext: grounded.insufficientContext,
      clarification: false,
      failureCategory: null,
    }, deps, input.question), deps, input.ownerId);
  } catch (error: unknown) {
    if (error instanceof HttpError && (error.statusCode === 404 || error.statusCode === 409)) throw error;
    const category = failureCategory(error);
    await claimMessage(deps, claim.id, conversation.id, {
      status: "failed",
      content: "",
      citations: [],
      insufficientContext: false,
      clarification: false,
      failureCategory: category,
    }, { status: "pending", updatedAt: claim.updatedAt });
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, "The answer could not be generated.");
  }
}

async function requireFinish(
  result: FinishResult,
  deps: ConversationDeps,
  ownerId: string,
): Promise<{ conversation: ConversationRecord; user: MessageRecord; assistant: MessageRecord }> {
  if (result.kind === "saved") return result;
  if (result.kind === "missing") throw new HttpError(404, "Conversation not found.");
  const still = await deps.conversations.findOwned(ownerId, result.conversationId);
  if (!still) throw new HttpError(404, "Conversation not found.");
  throw new HttpError(409, "This question was interrupted. Submit it again.");
}

type FinishResult =
  | { kind: "saved"; conversation: ConversationRecord; user: MessageRecord; assistant: MessageRecord }
  | { kind: "missing"; conversationId: string }
  | { kind: "lost-claim"; conversationId: string };

async function claimMessage(
  deps: ConversationDeps,
  id: string,
  conversationId: string,
  patch: Parameters<ConversationStore["updateMessage"]>[2],
  match: { status: MessageRecord["status"]; updatedAt?: string },
): Promise<MessageRecord | null> {
  try {
    return await deps.conversations.updateMessage(id, conversationId, patch, match);
  } catch (error: unknown) {
    if (isDuplicateKey(error)) return null;
    throw error;
  }
}

async function finish(
  conversation: ConversationRecord,
  user: MessageRecord,
  assistant: MessageRecord,
  patch: {
    content: string;
    citations: StoredCitation[];
    insufficientContext: boolean;
    clarification: boolean;
    failureCategory: string | null;
  },
  deps: ConversationDeps,
  question: string,
): Promise<FinishResult> {
  const updated = await claimMessage(deps, assistant.id, conversation.id, {
    ...patch,
    status: "completed",
  }, { status: "pending", updatedAt: assistant.updatedAt });
  if (!updated) return { kind: "lost-claim", conversationId: conversation.id };
  const title = conversation.title === DEFAULT_TITLE ? question.trim().slice(0, 80) : undefined;
  const touched = await deps.conversations.touch(conversation.ownerId, conversation.id, deps.now(), title);
  if (!touched) return { kind: "missing", conversationId: conversation.id };
  return { kind: "saved", conversation: touched, user, assistant: updated };
}

async function recentHistory(conversationId: string, requestId: string, deps: ConversationDeps): Promise<MessageRecord[]> {
  const page = await deps.conversations.listMessages(conversationId, 1, 50);
  return page.items
    .filter((message) => message.requestId !== requestId && message.status === "completed" && message.content.length > 0)
    .slice(-deps.historyTurns);
}

function presentAnswer(
  answer: string,
  insufficientContext: boolean,
  citations: StoredCitation[],
  question: string,
): { content: string; citations: StoredCitation[]; insufficientContext: boolean } {
  const evidence = `${question}\n${citations.map((citation) => citation.excerpt).join("\n")}`;
  const supported = numbersSupported(answer, evidence);
  const partial = insufficientContext && citations.length > 0 && answer !== INSUFFICIENT_ANSWER && supported;
  if (partial) return { content: answer, citations, insufficientContext: true };
  if (insufficientContext || !supported || citations.length === 0) {
    return { content: DOCUMENT_GAP, citations: [], insufficientContext: true };
  }
  return { content: answer, citations, insufficientContext: false };
}

function failureCategory(error: unknown): string {
  if (!(error instanceof HttpError)) return "provider";
  if (error.providerCode === "RESOURCE_EXHAUSTED") return "resource_exhausted";
  if (error.providerCode === "UNAVAILABLE") return "unavailable";
  if (error.providerCode === "DEADLINE_EXCEEDED" || error.statusCode === 504) return "timeout";
  if (error.statusCode === 429) return "rate_limit";
  if (error.statusCode === 503) return "unavailable";
  return "provider";
}

async function insertMessage(deps: ConversationDeps, input: Parameters<ConversationStore["insertMessage"]>[0]): Promise<MessageRecord> {
  try {
    return await deps.conversations.insertMessage(input);
  } catch (error: unknown) {
    if (isDuplicateKey(error)) throw new HttpError(409, "A question is already being answered in this conversation.");
    throw error;
  }
}

function isDuplicateKey(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === 11000;
}

async function requireConversation(ownerId: string, conversationId: string, deps: ConversationDeps): Promise<ConversationRecord> {
  const conversation = await deps.conversations.findOwned(ownerId, conversationId);
  if (!conversation) throw new HttpError(404, "Conversation not found.");
  return conversation;
}
