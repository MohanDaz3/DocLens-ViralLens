import { z } from "zod";
import { HttpError, type ApiFieldError } from "../../utils/http-error";

export function parseQuestion(body: unknown, maxCharacters: number): string {
  if (body === null || Array.isArray(body) || typeof body !== "object") {
    throw new HttpError(400, "Validation failed", [
      { path: "question", message: "Enter a question about this document." },
    ]);
  }
  const schema = z
    .object({
      question: z
        .string()
        .trim()
        .min(1, "Enter a question about this document.")
        .max(maxCharacters, "That question is too long."),
    })
    .strict();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "Validation failed", issues(parsed.error.issues));
  }
  return parsed.data.question;
}

function issues(problems: { path: PropertyKey[]; message: string }[]): ApiFieldError[] {
  return problems.map((problem) => ({
    path: problem.path.join("."),
    message: problem.message,
  }));
}
