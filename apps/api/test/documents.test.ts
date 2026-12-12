import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import express from "express";
import mongoose from "mongoose";
import { parseEnv } from "../src/config/env";
import { errorHandler } from "../src/middleware/error-handler";
import { createRequireAuth } from "../src/middleware/require-auth";
import type { DocumentStore } from "../src/modules/documents/documents.store";
import { deleteDocument, uploadDocument } from "../src/modules/documents/documents.service";
import type { CreateDocumentInput, IncomingPdf, StoredDocument } from "../src/modules/documents/documents.types";
import { createDocumentsRouter } from "../src/modules/documents/documents.routes";
import type { SessionUser } from "../src/modules/auth/session.service";
import { signAccessToken } from "../src/modules/auth/token.service";
import { createDocumentStorage } from "../src/storage/create-storage";
import { StorageError, type DocumentStorage, type SaveInput } from "../src/storage/document-storage";
import { LocalFileStorage, resolveStoragePath } from "../src/storage/local-file-storage";
import { GridFsStorage } from "../src/storage/gridfs-storage";

const now = new Date("2026-12-11T12:00:00.000Z");
const atlasUri = "mongodb+srv://user:secret-password@cluster.example.mongodb.net/doculens";

function user(id: string): SessionUser {
  return {
    id,
    name: id,
    email: `${id}@example.com`,
    role: "user",
    isActive: true,
    emailVerified: false,
    createdAt: now,
    updatedAt: now,
    refreshTokenHash: null,
    refreshTokenExpiresAt: null,
    previousRefreshTokenHash: null,
    refreshRotatedAt: null,
  };
}

function pdf(contents = "library"): Buffer {
  return Buffer.from(`%PDF-1.4\n${contents}\n%%EOF\n`);
}

function incoming(body: Buffer, name = "notes.pdf", mimetype = "application/pdf", exceeded = false): IncomingPdf {
  return {
    stream: Readable.from(body),
    originalname: name,
    mimetype,
    exceededLimit: () => exceeded,
  };
}

class MemoryStorage implements DocumentStorage {
  readonly provider = "gridfs" as const;
  readonly files = new Map<string, { body: Buffer; filename: string; contentType: string }>();
  failDelete = false;
  failSave = false;
  deleteCalls = 0;

  async save(file: SaveInput) {
    if (this.failSave) throw new StorageError("The document could not be stored.");
    const chunks: Buffer[] = [];
    for await (const chunk of file.stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const body = Buffer.concat(chunks);
    const storageKey = new mongoose.Types.ObjectId().toHexString();
    this.files.set(storageKey, { body, filename: file.filename, contentType: file.contentType });
    return { storageKey, storedName: file.filename, size: body.length };
  }

  async get(storageKey: string) {
    const record = this.files.get(storageKey);
    if (!record) throw new StorageError("Document file was not found.", "not_found");
    return Readable.from(record.body);
  }

  async delete(storageKey: string) {
    this.deleteCalls += 1;
    if (this.failDelete) throw new StorageError("The document could not be deleted.");
    if (!this.files.delete(storageKey)) {
      throw new StorageError("Document file was not found.", "not_found");
    }
  }
}

function memoryDocuments(): DocumentStore {
  const items: StoredDocument[] = [];
  return {
    async create(input: CreateDocumentInput) {
      const stamp = (input.createdAt ?? new Date()).toISOString();
      const record: StoredDocument = {
        id: randomBytes(12).toString("hex"),
        ownerId: input.ownerId,
        originalName: input.originalName,
        storedName: input.storedName,
        mimeType: input.mimeType,
        size: input.size,
        storageKey: input.storageKey,
        storageProvider: input.storageProvider,
        status: "uploaded",
        pageCount: null,
        processing: null,
        chunking: null,
        embedding: null,
        createdAt: stamp,
        updatedAt: stamp,
      };
      items.push(record);
      return record;
    },
    async list(ownerId, page, limit) {
      const owned = items
        .filter((item) => item.ownerId === ownerId)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
      const start = (page - 1) * limit;
      return { items: owned.slice(start, start + limit), total: owned.length };
    },
    async findOwned(ownerId, documentId) {
      return items.find((item) => item.ownerId === ownerId && item.id === documentId) ?? null;
    },
    async findByName(ownerId, originalName) {
      return items.find((item) => item.ownerId === ownerId && item.originalName === originalName) ?? null;
    },
    async removeOwned(ownerId, documentId) {
      const index = items.findIndex((item) => item.ownerId === ownerId && item.id === documentId);
      if (index < 0) return null;
      const [removed] = items.splice(index, 1);
      return removed ?? null;
    },
  };
}

function appFor(storage: DocumentStorage, store: DocumentStore, maxBytes = 1024 * 1024) {
  const accounts = [user("a".repeat(24)), user("b".repeat(24))];
  const app = express();
  app.use(
    "/api/documents",
    createDocumentsRouter({
      requireAuth: createRequireAuth({
        async findById(id) {
          return accounts.find((account) => account.id === id) ?? null;
        },
      }),
      storage,
      store,
      maxBytes,
      pages: {
        async replace() {},
        async deleteOwned() {},
        async deleteAttempt() {},
        async countAttempt() {
          return 0;
        },
        async listOwned() {
          return { items: [], total: 0 };
        },
      },
      chunks: {
        async replace() {},
        async deleteOwned() {},
        async deleteAttempt() {},
        async countAttempt() {
          return 0;
        },
        async listOwned() {
          return { items: [], total: 0 };
        },
      },
    }),
  );
  app.use(errorHandler);
  return { app, accounts };
}

async function listen(app: express.Express): Promise<Server> {
  const server = createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  return server;
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function withApp<T>(
  storage: DocumentStorage,
  store: DocumentStore,
  maxBytes: number,
  run: (base: string, tokenFor: (index: number) => string) => Promise<T>,
): Promise<T> {
  const { app, accounts } = appFor(storage, store, maxBytes);
  const server = await listen(app);
  try {
    const address = server.address() as AddressInfo;
    return await run(`http://127.0.0.1:${address.port}`, (index) => {
      const account = accounts[index];
      if (!account) throw new Error("missing account");
      return signAccessToken(account);
    });
  } finally {
    await close(server);
  }
}

function form(body: Buffer, name: string, type: string): FormData {
  const data = new FormData();
  data.append("file", new Blob([body], { type }), name);
  return data;
}

async function readStream(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

describe("document storage", () => {
  it("keeps the unused local helper from accepting traversed paths", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "doculens-"));
    try {
      const storage = new LocalFileStorage(root);
      const saved = await storage.save({
        stream: Readable.from(pdf("one")),
        filename: "notes.pdf",
        contentType: "application/pdf",
      });
      assert.match(saved.storageKey, /^[0-9a-f-]{36}\.pdf$/);
      assert.notEqual(saved.storageKey, "notes.pdf");
      assert.deepEqual(await readStream(await storage.get(saved.storageKey)), pdf("one"));
      assert.throws(() => resolveStoragePath(root, "../secret.pdf"), /Invalid storage key/);
      assert.equal(createDocumentStorage({ DOCUMENT_STORAGE_PROVIDER: "gridfs" }) instanceof GridFsStorage, true);
      assert.equal(createDocumentStorage({ DOCUMENT_STORAGE_PROVIDER: "gridfs" }) instanceof LocalFileStorage, false);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("requires GridFS and does not fall back to local disk", () => {
    assert.throws(
      () => createDocumentStorage({ DOCUMENT_STORAGE_PROVIDER: "local" }),
      /must be gridfs/,
    );
    assert.throws(
      () => parseEnv({ MONGODB_URI: atlasUri, DOCUMENT_STORAGE_PROVIDER: "local" }),
      /must be gridfs/,
    );
    const env = parseEnv({ MONGODB_URI: atlasUri, NODE_ENV: "production" });
    assert.equal(env.DOCUMENT_STORAGE_PROVIDER, "gridfs");
    assert.equal(env.MAX_DOCUMENT_SIZE_MB, 20);
  });
});

describe("document service", () => {
  it("cleans up the stored file when the database write fails", async () => {
    const storage = new MemoryStorage();
    const store = memoryDocuments();
    store.create = () => Promise.reject(new Error("write conflict"));
    await assert.rejects(
      () =>
        uploadDocument("a".repeat(24), incoming(pdf()), {
          storage,
          store,
          maxBytes: 1024,
        }),
      /could not be saved/,
    );
    assert.equal(storage.files.size, 0);
  });

  it("keeps the library record when file deletion fails", async () => {
    const storage = new MemoryStorage();
    const store = memoryDocuments();
    const deps = { storage, store, maxBytes: 1024, pages: { async deleteOwned() {} }, chunks: { async deleteOwned() {} } };
    const created = await uploadDocument("a".repeat(24), incoming(pdf()), deps);
    storage.failDelete = true;
    await assert.rejects(
      () => deleteDocument("a".repeat(24), created.id, deps),
      /library record was kept/,
    );
    assert.equal(storage.files.size, 1);
    assert.ok(await store.findOwned("a".repeat(24), created.id));
  });

  it("does not create metadata when GridFS upload fails", async () => {
    const storage = new MemoryStorage();
    const store = memoryDocuments();
    storage.failSave = true;
    await assert.rejects(
      () => uploadDocument("a".repeat(24), incoming(pdf()), { storage, store, maxBytes: 1024 }),
      /could not be stored/,
    );
    assert.equal((await store.list("a".repeat(24), 1, 20)).total, 0);
  });

  it("does not delete a legacy local file through GridFS", async () => {
    const storage = new MemoryStorage();
    const store = memoryDocuments();
    const legacy = await store.create({
      ownerId: "a".repeat(24),
      originalName: "old.pdf",
      storedName: "11111111-1111-4111-8111-111111111111.pdf",
      mimeType: "application/pdf",
      size: 10,
      storageKey: "11111111-1111-4111-8111-111111111111.pdf",
      storageProvider: "local",
    });
    await assert.rejects(
      () => deleteDocument("a".repeat(24), legacy.id, { storage, store, pages: { async deleteOwned() {} }, chunks: { async deleteOwned() {} } }),
      /has not been migrated/,
    );
    assert.equal(storage.deleteCalls, 0);
    assert.ok(await store.findOwned("a".repeat(24), legacy.id));
  });
});

describe("document routes", () => {
  it("uploads, lists, reads, and deletes only the caller's documents", async () => {
    const storage = new MemoryStorage();
    const store = memoryDocuments();
    await withApp(storage, store, 1024, async (base, tokenFor) => {
      const missing = await fetch(`${base}/api/documents`, { method: "POST" });
      assert.equal(missing.status, 401);

      const empty = await fetch(`${base}/api/documents`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenFor(0)}` },
      });
      assert.equal(empty.status, 400);

      const text = await fetch(`${base}/api/documents`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenFor(0)}` },
        body: form(Buffer.from("hello"), "notes.txt", "text/plain"),
      });
      assert.equal(text.status, 415);

      const forged = await fetch(`${base}/api/documents`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenFor(0)}` },
        body: form(Buffer.from("not a pdf"), "notes.pdf", "application/pdf"),
      });
      assert.equal(forged.status, 415);

      const blank = await fetch(`${base}/api/documents`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenFor(0)}` },
        body: form(Buffer.alloc(0), "empty.pdf", "application/pdf"),
      });
      assert.equal(blank.status, 400);

      const created = await fetch(`${base}/api/documents`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenFor(0)}` },
        body: form(pdf("alpha"), "../../Quarterly Report.pdf", "application/pdf"),
      });
      assert.equal(created.status, 201);
      const createdBody = (await created.json()) as {
        data: { document: Record<string, unknown> };
      };
      const document = createdBody.data.document;
      assert.equal(document.originalName, "Quarterly Report.pdf");
      assert.equal(document.status, "uploaded");
      assert.equal(Object.hasOwn(document, "storageKey"), false);
      assert.equal(Object.hasOwn(document, "storedName"), false);
      assert.equal(Object.hasOwn(document, "storageProvider"), false);
      assert.equal(Object.hasOwn(document, "ownerId"), false);
      const id = document.id;
      assert.equal(typeof id, "string");

      const again = await fetch(`${base}/api/documents`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenFor(0)}` },
        body: form(pdf("beta"), "Quarterly Report.pdf", "application/pdf"),
      });
      const againBody = (await again.json()) as { message: string };
      assert.equal(again.status, 409);
      assert.equal(againBody.message, "A document with this name is already in your library.");
      assert.equal(storage.files.size, 1);
      for (const [key, record] of storage.files) {
        assert.match(key, /^[a-f0-9]{24}$/);
        assert.equal(record.contentType, "application/pdf");
        assert.equal(record.filename.endsWith(".pdf"), true);
      }

      const list = await fetch(`${base}/api/documents?limit=1`, {
        headers: { Authorization: `Bearer ${tokenFor(0)}` },
      });
      const listBody = (await list.json()) as {
        data: { documents: { id: string }[]; total: number; page: number; limit: number };
      };
      assert.equal(list.status, 200);
      assert.equal(listBody.data.total, 1);
      assert.equal(listBody.data.documents.length, 1);
      assert.equal(listBody.data.page, 1);
      assert.equal(listBody.data.limit, 1);

      const detail = await fetch(`${base}/api/documents/${String(id)}`, {
        headers: { Authorization: `Bearer ${tokenFor(0)}` },
      });
      assert.equal(detail.status, 200);

      const other = await fetch(`${base}/api/documents/${String(id)}`, {
        headers: { Authorization: `Bearer ${tokenFor(1)}` },
      });
      assert.equal(other.status, 404);
      const otherList = await fetch(`${base}/api/documents`, {
        headers: { Authorization: `Bearer ${tokenFor(1)}` },
      });
      const otherListBody = (await otherList.json()) as { data: { total: number } };
      assert.equal(otherListBody.data.total, 0);
      const otherDelete = await fetch(`${base}/api/documents/${String(id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${tokenFor(1)}` },
      });
      assert.equal(otherDelete.status, 404);

      const invalid = await fetch(`${base}/api/documents/not-an-id`, {
        headers: { Authorization: `Bearer ${tokenFor(0)}` },
      });
      assert.equal(invalid.status, 400);

      const removed = await fetch(`${base}/api/documents/${String(id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${tokenFor(0)}` },
      });
      assert.equal(removed.status, 200);
      const after = await fetch(`${base}/api/documents/${String(id)}`, {
        headers: { Authorization: `Bearer ${tokenFor(0)}` },
      });
      assert.equal(after.status, 404);
    });
  });

  it("lets another account upload the same file name", async () => {
    const storage = new MemoryStorage();
    await withApp(storage, memoryDocuments(), 1024, async (base, tokenFor) => {
      const first = await fetch(`${base}/api/documents`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenFor(0)}` },
        body: form(pdf("alpha"), "Shared Name.pdf", "application/pdf"),
      });
      assert.equal(first.status, 201);
      const second = await fetch(`${base}/api/documents`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenFor(1)}` },
        body: form(pdf("beta"), "Shared Name.pdf", "application/pdf"),
      });
      assert.equal(second.status, 201);
    });
    assert.equal(storage.files.size, 2);
  });

  it("rejects an oversized PDF and does not keep the file", async () => {
    const storage = new MemoryStorage();
    await withApp(storage, memoryDocuments(), 32, async (base, tokenFor) => {
      const response = await fetch(`${base}/api/documents`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenFor(0)}` },
        body: form(Buffer.concat([pdf(), Buffer.alloc(64)]), "large.pdf", "application/pdf"),
      });
      assert.equal(response.status, 413);
    });
    assert.equal(storage.files.size, 0);
  });
});
