import { Router } from "express";
import { env } from "../../config/env";
import { requireAuth } from "../../middleware/require-auth";
import { mongooseDocumentStore } from "../documents/documents.store";
import type { QaDeps } from "../qa/qa.service";
import { createConversationHandlers } from "./conversation.controller";
import { mongooseConversationStore } from "./conversation.persistence";
import type { ConversationDeps } from "./conversation.service";
import type { ConversationStore } from "./conversation.types";

export function conversationDeps(qa: QaDeps, store: ConversationStore = mongooseConversationStore): ConversationDeps {
  return {
    documents: mongooseDocumentStore,
    conversations: store,
    qa,
    historyTurns: env.CONVERSATION_HISTORY_TURNS,
    staleMs: env.CONVERSATION_STALE_MS,
    maxQuestionChars: env.RAG_MAX_QUESTION_CHARS,
    now: () => new Date(),
  };
}

export function createConversationRouter(deps: ConversationDeps): Router {
  const handlers = createConversationHandlers(deps);
  const router = Router();
  router.get("/:conversationId", requireAuth, handlers.detail);
  router.delete("/:conversationId", requireAuth, handlers.remove);
  router.post("/:conversationId/messages", requireAuth, handlers.message);
  return router;
}
