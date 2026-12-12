import { z } from "zod";
import { HttpError, type ApiFieldError } from "../../utils/http-error";

const OBJECT_ID = /^[a-fA-F0-9]{24}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{8,80}$/;

export function parseConversationId(value: string): string {
  if (!OBJECT_ID.test(value)) throw new HttpError(400, "Invalid conversation ID.");
  return value;
}

export function parseConversationPage(query: unknown): { page: number; limit: number } {
  const schema = z.object({
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().positive().max(50).default(20),
  });
  const parsed = schema.safeParse(query ?? {});
  if (!parsed.success) throw new HttpError(400, "Validation failed", issues(parsed.error.issues));
  return parsed.data;
}

export function parseCreateConversation(body: unknown): { title: string | null } {
  const schema = z.object({
    title: z.string().trim().min(1).max(120).optional(),
  }).strict();
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw new HttpError(400, "Validation failed", issues(parsed.error.issues));
  return { title: parsed.data.title ?? null };
}

export function parseConversationMessage(body: unknown, maxCharacters: number): { question: string; requestId: string } {
  const schema = z.object({
    question: z.string().trim().min(1, "Enter a question about this document.").max(maxCharacters, "That question is too long."),
    requestId: z.string().trim().regex(REQUEST_ID, "Enter a request id for this question."),
  }).strict();
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new HttpError(400, "Validation failed", issues(parsed.error.issues));
  return parsed.data;
}

function issues(problems: { path: PropertyKey[]; message: string }[]): ApiFieldError[] {
  return problems.map((problem) => ({
    path: problem.path.join("."),
    message: problem.message,
  }));
}
