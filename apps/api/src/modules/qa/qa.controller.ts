import type { NextFunction, Request, Response } from "express";
import { HttpError } from "../../utils/http-error";
import { parseDocumentId } from "../documents/documents.validation";
import { answerDocumentQuestion, type QaDeps } from "./qa.service";
import { parseQuestion } from "./qa.validation";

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

export function createAskHandler(qa: QaDeps) {
  return async function ask(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = parseDocumentId(routeParam(req, "id"));
      const question = parseQuestion(req.body, qa.maxQuestionChars);
      const result = await answerDocumentQuestion(
        { ownerId: ownerId(req), documentId: id, question },
        qa,
      );
      res.status(200).json({
        success: true,
        message: result.clarification
          ? "A clarification is needed"
          : result.evidence.decision === "conflicting"
            ? "The document contains conflicting evidence"
            : result.insufficientContext
              ? "The document does not answer that"
              : "Answer generated",
        data: result,
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}
