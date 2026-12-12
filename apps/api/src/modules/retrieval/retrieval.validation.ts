import { z } from "zod";
import { HttpError, type ApiFieldError } from "../../utils/http-error";
import { MAX_QUERY_CHARACTERS } from "./retrieval.types";

const searchBodySchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(1, "Enter a question about this document.")
      .max(MAX_QUERY_CHARACTERS, "That question is too long."),
    limit: z.number().int().positive().optional(),
  })
  .strict();

export function parseSearchBody(
  body: unknown,
  bounds: { defaultLimit: number; maxLimit: number },
): { query: string; limit: number } {
  if (body === null || Array.isArray(body) || typeof body !== "object") {
    throw new HttpError(400, "Validation failed", [
      { path: "query", message: "Enter a question about this document." },
    ]);
  }
  const parsed = searchBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "Validation failed", issues(parsed.error.issues));
  }
  const limit = parsed.data.limit ?? bounds.defaultLimit;
  if (limit > bounds.maxLimit) {
    throw new HttpError(400, "Validation failed", [
      { path: "limit", message: `Choose at most ${bounds.maxLimit} sections.` },
    ]);
  }
  return { query: parsed.data.query, limit };
}

function issues(problems: { path: PropertyKey[]; message: string }[]): ApiFieldError[] {
  return problems.map((problem) => ({
    path: problem.path.join("."),
    message: problem.message,
  }));
}
