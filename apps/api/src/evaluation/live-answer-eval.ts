import { redactConnectionDetails } from "../config/database-error";

export type MongooseHandle = {
  Types: { ObjectId: new (value: string) => object };
  connection: {
    collection(name: string): {
      findOne(filter: object): Promise<unknown>;
    };
  };
};

export function resolveImportedMongoose(loaded: unknown): MongooseHandle {
  const selected = hasMongooseHandle(loaded)
    ? loaded
    : loaded && typeof loaded === "object" && "default" in loaded
      ? loaded.default
      : undefined;
  if (!hasMongooseHandle(selected)) {
    throw new TypeError("Mongoose module did not expose a connection.");
  }
  return selected;
}

export async function readEvaluationDocument(
  mongoose: MongooseHandle,
  documentId: string,
  expectedName: string,
): Promise<{ ownerId: string } | null> {
  const document = await mongoose.connection.collection("documents").findOne({
    _id: new mongoose.Types.ObjectId(documentId),
  });
  if (!document || typeof document !== "object") return null;
  const record = document as { originalName?: unknown; owner?: unknown };
  if (record.originalName !== expectedName) return null;
  const ownerId = ownerIdOf(record.owner);
  return ownerId ? { ownerId } : null;
}

export function evaluationStackEnabled(source: { NODE_ENV?: string; DEBUG?: string }): boolean {
  return source.NODE_ENV === "development" || (source.DEBUG ?? "").trim().length > 0;
}

export function formatEvaluationFailure(error: unknown, stage: string, includeStack: boolean): string {
  const name = error instanceof Error ? error.name : "Error";
  const message = sanitizeEvaluationMessage(error instanceof Error ? error.message : "Unknown evaluation error");
  const lines = [`Answer evaluation failed at ${stage} (${name}): ${message}`];
  if (includeStack && error instanceof Error && typeof error.stack === "string") {
    lines.push(sanitizeEvaluationMessage(error.stack));
  }
  return `${lines.join("\n")}\n`;
}

function hasMongooseHandle(value: unknown): value is MongooseHandle {
  if (!value || typeof value !== "object") return false;
  const candidate = value as { Types?: { ObjectId?: unknown }; connection?: { collection?: unknown } };
  return typeof candidate.Types?.ObjectId === "function" && typeof candidate.connection?.collection === "function";
}

function ownerIdOf(owner: unknown): string | null {
  if (typeof owner === "string" && owner.trim().length > 0) return owner;
  if (!owner || typeof owner !== "object" || !("toString" in owner) || typeof owner.toString !== "function") return null;
  const value = owner.toString();
  return value.length > 0 && value !== "[object Object]" ? value : null;
}

function sanitizeEvaluationMessage(message: string): string {
  const withoutUri = redactConnectionDetails(message, "");
  return withoutUri
    .replace(/\bAIza[0-9A-Za-z_-]{10,}\b/g, "[redacted]")
    .replace(/\b(api[_-]?key|authorization|bearer)\b\s*[:=]\s*\S+/gi, "$1=[redacted]");
}
