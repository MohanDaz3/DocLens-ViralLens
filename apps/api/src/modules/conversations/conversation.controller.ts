import type { NextFunction, Request, Response } from "express";
import { HttpError } from "../../utils/http-error";
import { parseDocumentId } from "../documents/documents.validation";
import {
  createConversation,
  deleteConversation,
  getConversation,
  listConversations,
  submitConversationMessage,
  type ConversationDeps,
} from "./conversation.service";
import { parseConversationId, parseConversationMessage, parseConversationPage, parseCreateConversation } from "./conversation.validation";

function routeParam(req: Request, name: string): string {
  const value = req.params[name];
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function ownerId(req: Request): string {
  const id = req.auth?.id;
  if (!id) throw new HttpError(401, "Authentication required.");
  return id;
}

export function createConversationHandlers(deps: ConversationDeps) {
  return {
    create(req: Request, res: Response, next: NextFunction): void {
      void handle(next, async () => {
        const created = await createConversation({
          ownerId: ownerId(req),
          documentId: parseDocumentId(routeParam(req, "id")),
          title: parseCreateConversation(req.body).title,
        }, deps);
        res.status(201).json({ success: true, message: "Conversation started", data: created });
      });
    },
    list(req: Request, res: Response, next: NextFunction): void {
      void handle(next, async () => {
        const page = parseConversationPage(req.query);
        const listed = await listConversations({
          ownerId: ownerId(req),
          documentId: parseDocumentId(routeParam(req, "id")),
          ...page,
        }, deps);
        res.status(200).json({ success: true, message: "Conversations", data: listed });
      });
    },
    detail(req: Request, res: Response, next: NextFunction): void {
      void handle(next, async () => {
        const page = parseConversationPage(req.query);
        const conversation = await getConversation({
          ownerId: ownerId(req),
          conversationId: parseConversationId(routeParam(req, "conversationId")),
          ...page,
        }, deps);
        res.status(200).json({ success: true, message: "Conversation", data: conversation });
      });
    },
    remove(req: Request, res: Response, next: NextFunction): void {
      void handle(next, async () => {
        await deleteConversation({
          ownerId: ownerId(req),
          conversationId: parseConversationId(routeParam(req, "conversationId")),
        }, deps);
        res.status(200).json({ success: true, message: "Conversation deleted", data: null });
      });
    },
    message(req: Request, res: Response, next: NextFunction): void {
      void handle(next, async () => {
        const body = parseConversationMessage(req.body, deps.maxQuestionChars);
        const turn = await submitConversationMessage({
          ownerId: ownerId(req),
          conversationId: parseConversationId(routeParam(req, "conversationId")),
          question: body.question,
          requestId: body.requestId,
        }, deps);
        res.status(200).json({ success: true, message: "Answer recorded", data: turn });
      });
    },
  };
}

async function handle(next: NextFunction, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error: unknown) {
    next(error);
  }
}
