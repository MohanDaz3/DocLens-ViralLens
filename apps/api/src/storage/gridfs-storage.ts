import { Transform } from "node:stream";
import type { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import mongoose from "mongoose";
import { HttpError } from "../utils/http-error";
import { StorageError, type DocumentStorage, type SavedObject, type SaveInput } from "./document-storage";

export const PDF_BUCKET_NAME = "pdfFiles";

const GRIDFS_ID = /^[a-fA-F0-9]{24}$/;

type BucketDb = NonNullable<(typeof mongoose.connection)["db"]>;

export type PdfUploadStream = Writable & {
  id?: { toHexString(): string };
  abort?: (callback?: (error?: Error | null) => void) => void;
};

export type PdfBucket = {
  openUploadStream: (
    filename: string,
    options?: { contentType?: string; metadata?: Record<string, unknown> },
  ) => PdfUploadStream;
  openDownloadStream: (id: mongoose.Types.ObjectId) => Readable;
  delete: (id: mongoose.Types.ObjectId) => Promise<void>;
};

type BucketSource = {
  readyState: number;
  db?: BucketDb | null;
};

const buckets = new WeakMap<object, PdfBucket>();

export function bucketForConnection(
  connection: BucketSource,
  create: (db: BucketDb) => PdfBucket = (db) =>
    new mongoose.mongo.GridFSBucket(db, { bucketName: PDF_BUCKET_NAME }) as unknown as PdfBucket,
): PdfBucket {
  if (connection.readyState !== 1 || !connection.db) {
    throw new StorageError("MongoDB is not connected.");
  }
  const existing = buckets.get(connection.db);
  if (existing) return existing;
  const bucket = create(connection.db);
  buckets.set(connection.db, bucket);
  return bucket;
}

export class GridFsStorage implements DocumentStorage {
  readonly provider = "gridfs" as const;

  constructor(private readonly bucketFor: () => PdfBucket = () => bucketForConnection(mongoose.connection)) {}

  async save(file: SaveInput): Promise<SavedObject> {
    const bucket = this.bucketFor();
    const upload = bucket.openUploadStream(file.filename, {
      contentType: file.contentType,
      metadata: {
        originalName: file.filename,
        mimeType: file.contentType,
      },
    });
    let size = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        callback(null, chunk);
      },
    });

    try {
      await pipeline(file.stream, counter, upload);
    } catch (error: unknown) {
      await abortUpload(bucket, upload);
      if (error instanceof HttpError) throw error;
      throw new StorageError("The document could not be stored.");
    }

    const storageKey = upload.id?.toHexString();
    if (!storageKey) {
      throw new StorageError("The document could not be stored.");
    }
    return { storageKey, storedName: file.filename, size };
  }

  async get(storageKey: string): Promise<Readable> {
    const id = parseGridFsId(storageKey);
    const stream = this.bucketFor().openDownloadStream(id);
    return await new Promise((resolve, reject) => {
      const fail = (error: unknown) => {
        reject(mapStorageError(error, "The document could not be read."));
      };
      stream.once("error", fail);
      stream.once("file", () => {
        stream.removeListener("error", fail);
        stream.pause();
        resolve(stream);
      });
      // The driver looks up the file on the first read. Waiting for `file` without reading never settles.
      stream.resume();
    });
  }

  async delete(storageKey: string): Promise<void> {
    const id = parseGridFsId(storageKey);
    try {
      await this.bucketFor().delete(id);
    } catch (error: unknown) {
      throw mapStorageError(error, "The document could not be deleted.");
    }
  }
}

export function parseGridFsId(storageKey: string): mongoose.Types.ObjectId {
  if (!GRIDFS_ID.test(storageKey)) {
    throw new StorageError("Invalid storage key.", "invalid_key");
  }
  return new mongoose.Types.ObjectId(storageKey);
}

async function abortUpload(bucket: PdfBucket, upload: PdfUploadStream): Promise<void> {
  await new Promise<void>((resolve) => {
    if (upload.abort) {
      upload.abort(() => resolve());
      return;
    }
    upload.destroy();
    resolve();
  });
  if (!upload.id) return;
  try {
    await bucket.delete(new mongoose.Types.ObjectId(upload.id.toHexString()));
  } catch {
    // The file document may never have been committed.
  }
}

function mapStorageError(error: unknown, fallback: string): StorageError {
  if (error instanceof StorageError) return error;
  const message = error instanceof Error ? error.message : "";
  if (/file not found/i.test(message)) {
    return new StorageError("Document file was not found.", "not_found");
  }
  return new StorageError(fallback);
}
