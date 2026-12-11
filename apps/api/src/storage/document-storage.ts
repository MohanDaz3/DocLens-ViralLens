import type { Readable } from "node:stream";

export type StorageProviderName = "gridfs" | "local";

export type SaveInput = {
  stream: Readable;
  filename: string;
  contentType: string;
};

export type SavedObject = {
  storageKey: string;
  storedName: string;
  size: number;
};

export type StorageFailureCode = "failed" | "not_found" | "invalid_key";

export class StorageError extends Error {
  readonly code: StorageFailureCode;

  constructor(message: string, code: StorageFailureCode = "failed") {
    super(message);
    this.name = "StorageError";
    this.code = code;
  }
}

export interface DocumentStorage {
  readonly provider: StorageProviderName;
  save(file: SaveInput): Promise<SavedObject>;
  get(storageKey: string): Promise<Readable>;
  delete(storageKey: string): Promise<void>;
}
