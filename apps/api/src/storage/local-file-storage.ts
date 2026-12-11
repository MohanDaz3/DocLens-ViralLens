import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DocumentStorage, SavedObject, SaveInput, StorageError } from "./document-storage";

const STORAGE_KEY =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$/i;

export function resolveStoragePath(root: string, storageKey: string): string {
  if (!STORAGE_KEY.test(storageKey)) {
    throw new StorageError("Invalid storage key.", "invalid_key");
  }

  const rootResolved = path.resolve(root);
  const full = path.resolve(rootResolved, storageKey);
  const relative = path.relative(rootResolved, full);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new StorageError("Invalid storage key.", "invalid_key");
  }

  return full;
}

/**
 * Disk storage kept only so tests can show path traversal is rejected.
 * The application factory never selects this provider.
 */
export class LocalFileStorage implements DocumentStorage {
  readonly provider = "local" as const;

  constructor(private readonly root: string) {}

  async save(file: SaveInput): Promise<SavedObject> {
    const storedName = `${randomUUID()}.pdf`;
    const destination = resolveStoragePath(this.root, storedName);
    try {
      await fs.mkdir(this.root, { recursive: true });
      await pipeline(file.stream, createWriteStream(destination));
    } catch {
      throw new StorageError("The document could not be stored.");
    }
    const stat = await fs.stat(destination);
    return { storageKey: storedName, storedName, size: stat.size };
  }

  async get(storageKey: string): Promise<Readable> {
    const source = resolveStoragePath(this.root, storageKey);
    try {
      await fs.access(source);
    } catch (error: unknown) {
      if (isMissingFile(error)) {
        throw new StorageError("Document file was not found.", "not_found");
      }
      throw new StorageError("The document could not be read.");
    }
    return createReadStream(source);
  }

  async delete(storageKey: string): Promise<void> {
    const source = resolveStoragePath(this.root, storageKey);
    try {
      await fs.unlink(source);
    } catch (error: unknown) {
      if (isMissingFile(error)) {
        throw new StorageError("Document file was not found.", "not_found");
      }
      throw new StorageError("The document could not be deleted.");
    }
  }
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}
