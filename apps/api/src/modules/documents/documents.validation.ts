import { Readable } from "node:stream";
import { z } from "zod";
import { HttpError, type ApiFieldError } from "../../utils/http-error";

const PDF_MAGIC = Buffer.from("%PDF-");
const OBJECT_ID = /^[a-fA-F0-9]{24}$/;

const listQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(50).default(20),
});

export function parseListQuery(query: unknown): { page: number; limit: number } {
  const parsed = listQuerySchema.safeParse(query ?? {});
  if (!parsed.success) {
    throw new HttpError(400, "Validation failed", issues(parsed.error.issues));
  }
  return parsed.data;
}

export function parseDocumentId(value: string): string {
  if (!OBJECT_ID.test(value)) {
    throw new HttpError(400, "Invalid document ID.");
  }
  return value;
}

export function sanitizeOriginalName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").replace(/^\.+/, "").trim();
  const limited = cleaned.slice(0, 180);
  if (!limited) return "document.pdf";
  return limited.toLowerCase().endsWith(".pdf") ? limited : `${limited}.pdf`;
}

export async function openPdfStream(source: Readable, maxBytes: number): Promise<Readable> {
  const reader = source[Symbol.asyncIterator]();
  const chunks: Buffer[] = [];
  let collected = 0;
  while (collected < PDF_MAGIC.length) {
    const step = await reader.next();
    if (step.done) break;
    const chunk = Buffer.isBuffer(step.value) ? step.value : Buffer.from(step.value);
    chunks.push(chunk);
    collected += chunk.length;
  }

  const header = Buffer.concat(chunks);
  if (header.length === 0) {
    throw new HttpError(400, "The PDF is empty.");
  }
  if (header.length < PDF_MAGIC.length || !header.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
    throw new HttpError(415, "This file is not a valid PDF.");
  }
  if (header.length > maxBytes) {
    throw new HttpError(413, "This PDF is larger than the upload limit.");
  }

  let size = 0;
  async function* replay(): AsyncGenerator<Buffer> {
    yield header;
    size += header.length;
    while (true) {
      const step = await reader.next();
      if (step.done) return;
      const chunk = Buffer.isBuffer(step.value) ? step.value : Buffer.from(step.value);
      size += chunk.length;
      if (size > maxBytes) {
        throw new HttpError(413, "This PDF is larger than the upload limit.");
      }
      yield chunk;
    }
  }

  return Readable.from(replay());
}

function issues(problems: { path: PropertyKey[]; message: string }[]): ApiFieldError[] {
  return problems.map((problem) => ({
    path: problem.path.join("."),
    message: problem.message,
  }));
}
