import assert from "node:assert/strict";
import { Readable, Writable } from "node:stream";
import { describe, it } from "node:test";
import mongoose from "mongoose";
import { HttpError } from "../src/utils/http-error";
import { StorageError } from "../src/storage/document-storage";
import {
  bucketForConnection,
  GridFsStorage,
  PDF_BUCKET_NAME,
  type PdfBucket,
  type PdfUploadStream,
} from "../src/storage/gridfs-storage";

type StoredFile = {
  filename: string;
  contentType?: string;
  metadata?: Record<string, unknown>;
  body: Buffer;
};

class FakeBucket implements PdfBucket {
  readonly files = new Map<string, StoredFile>();
  failDelete = false;
  deleteCalls = 0;

  openUploadStream(
    filename: string,
    options?: { contentType?: string; metadata?: Record<string, unknown> },
  ): PdfUploadStream {
    const id = new mongoose.Types.ObjectId();
    const chunks: Buffer[] = [];
    const upload = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(Buffer.from(chunk));
        callback();
      },
    }) as PdfUploadStream;
    upload.id = id;
    upload.on("finish", () => {
      this.files.set(id.toHexString(), {
        filename,
        contentType: options?.contentType,
        metadata: options?.metadata,
        body: Buffer.concat(chunks),
      });
    });
    return upload;
  }

  openDownloadStream(id: mongoose.Types.ObjectId): Readable {
    const record = this.files.get(id.toHexString());
    let started = false;
    const stream = new Readable({
      read() {
        if (started) return;
        started = true;
        queueMicrotask(() => {
          if (!record) {
            stream.destroy(new Error(`File not found for id ${id.toHexString()}`));
            return;
          }
          stream.emit("file", { _id: id, filename: record.filename });
          stream.push(record.body);
          stream.push(null);
        });
      },
    });
    return stream;
  }

  async delete(id: mongoose.Types.ObjectId): Promise<void> {
    this.deleteCalls += 1;
    if (this.failDelete) throw new Error("delete failed");
    if (!this.files.delete(id.toHexString())) {
      throw new Error(`File not found for id ${id.toHexString()}`);
    }
  }
}

function storageFor(bucket = new FakeBucket()) {
  return { bucket, storage: new GridFsStorage(() => bucket) };
}

async function readStream(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

describe("GridFS storage", () => {
  it("stores a PDF under a unique file id and keeps the original filename", async () => {
    const { bucket, storage } = storageFor();
    const body = Buffer.from("%PDF-1.4\nnotes\n%%EOF\n");
    const first = await storage.save({
      stream: Readable.from(body),
      filename: "Quarterly Report.pdf",
      contentType: "application/pdf",
    });
    const second = await storage.save({
      stream: Readable.from(body),
      filename: "Quarterly Report.pdf",
      contentType: "application/pdf",
    });

    assert.notEqual(first.storageKey, second.storageKey);
    assert.match(first.storageKey, /^[a-f0-9]{24}$/);
    assert.equal(first.storedName, "Quarterly Report.pdf");
    assert.equal(first.size, body.length);
    const record = bucket.files.get(first.storageKey);
    assert.equal(record?.filename, "Quarterly Report.pdf");
    assert.equal(record?.contentType, "application/pdf");
    assert.equal(record?.metadata?.originalName, "Quarterly Report.pdf");
    assert.equal(record?.metadata?.mimeType, "application/pdf");
    assert.deepEqual(await readStream(await storage.get(first.storageKey)), body);
  });

  it("reports a missing file and deletes an existing one", async () => {
    const { bucket, storage } = storageFor();
    const saved = await storage.save({
      stream: Readable.from(Buffer.from("%PDF-1.4\n")),
      filename: "notes.pdf",
      contentType: "application/pdf",
    });
    await storage.delete(saved.storageKey);
    assert.equal(bucket.files.has(saved.storageKey), false);
    await assert.rejects(() => storage.get(saved.storageKey), (error: unknown) => {
      return error instanceof StorageError && error.code === "not_found";
    });
    await assert.rejects(() => storage.delete(saved.storageKey), (error: unknown) => {
      return error instanceof StorageError && error.code === "not_found";
    });
  });

  it("rejects a legacy local storage key instead of treating it as a GridFS id", async () => {
    const { bucket, storage } = storageFor();
    await assert.rejects(
      () => storage.delete("11111111-1111-4111-8111-111111111111.pdf"),
      (error: unknown) => error instanceof StorageError && error.code === "invalid_key",
    );
    assert.equal(bucket.deleteCalls, 0);
  });

  it("removes a partial upload when the stream fails", async () => {
    const { bucket, storage } = storageFor();
    async function* fail(): AsyncGenerator<Buffer> {
      yield Buffer.from("%PDF-");
      throw new HttpError(413, "This PDF is larger than the upload limit.");
    }
    await assert.rejects(
      () =>
        storage.save({
          stream: Readable.from(fail()),
          filename: "large.pdf",
          contentType: "application/pdf",
        }),
      (error: unknown) => error instanceof HttpError && error.statusCode === 413,
    );
    assert.equal(bucket.files.size, 0);
  });

  it("reuses one bucket for the current connection and waits until MongoDB is connected", () => {
    const database = { name: "doculens" };
    let created = 0;
    const connection = {
      readyState: 1,
      db: database as unknown as NonNullable<typeof mongoose.connection.db>,
    };
    const create = () => {
      created += 1;
      return new FakeBucket();
    };
    const first = bucketForConnection(connection, create);
    const second = bucketForConnection(connection, create);
    assert.equal(first, second);
    assert.equal(created, 1);

    const replacement = { name: "doculens-next" };
    const reconnected = bucketForConnection(
      { readyState: 1, db: replacement as unknown as NonNullable<typeof mongoose.connection.db> },
      () => new FakeBucket(),
    );
    assert.notEqual(first, reconnected);
    assert.throws(() => bucketForConnection({ readyState: 0, db: null }), /not connected/);
    assert.equal(PDF_BUCKET_NAME, "pdfFiles");
  });
});
