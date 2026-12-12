import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import express from "express";
import mongoose from "mongoose";
import { errorHandler } from "../src/middleware/error-handler";
import { createRequireAuth } from "../src/middleware/require-auth";
import type { DocumentStore } from "../src/modules/documents/documents.store";
import { uploadDocument } from "../src/modules/documents/documents.service";
import type { CreateDocumentInput, ExtractedPage, IncomingPdf, StoredDocument } from "../src/modules/documents/documents.types";
import { createDocumentsRouter } from "../src/modules/documents/documents.routes";
import type { ExtractionDocuments, PageRepository } from "../src/modules/documents/extraction.types";
import { extractDocument, type ExtractionDeps, type PdfReader } from "../src/modules/documents/pdf-extraction.service";
import { assemblePageText } from "../src/modules/documents/pdf-text";
import type { SessionUser } from "../src/modules/auth/session.service";
import { signAccessToken } from "../src/modules/auth/token.service";
import { StorageError, type DocumentStorage, type SaveInput } from "../src/storage/document-storage";
import { scannedPdf, textPdf } from "./synthetic-pdf";

const now = new Date("2026-12-11T12:00:00.000Z");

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

class MemoryStorage implements DocumentStorage {
  readonly provider = "gridfs" as const;
  readonly files = new Map<string, Buffer>();
  getCalls = 0;

  async save(file: SaveInput) {
    const chunks: Buffer[] = [];
    for await (const chunk of file.stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const body = Buffer.concat(chunks);
    const storageKey = new mongoose.Types.ObjectId().toHexString();
    this.files.set(storageKey, body);
    return { storageKey, storedName: file.filename, size: body.length };
  }

  async get(storageKey: string) {
    this.getCalls += 1;
    const body = this.files.get(storageKey);
    if (!body) throw new StorageError("Document file was not found.", "not_found");
    return Readable.from(body);
  }

  async delete(storageKey: string) {
    if (!this.files.delete(storageKey)) {
      throw new StorageError("Document file was not found.", "not_found");
    }
  }
}

type Row = ExtractedPage & { ownerId: string; documentId: string; attemptId: string };

function memoryLibrary() {
  const items: StoredDocument[] = [];
  const attempts = new Map<string, string>();
  const rows: Row[] = [];
  let failReplace = false;

  const store: DocumentStore = {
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
      const owned = items.filter((item) => item.ownerId === ownerId);
      return { items: owned.slice((page - 1) * limit, page * limit), total: owned.length };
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

  const documents: ExtractionDocuments = {
    async findById(documentId) {
      return items.find((item) => item.id === documentId) ?? null;
    },
    async claim(documentId, attemptId) {
      const record = items.find((item) => item.id === documentId);
      if (!record) return null;
      if (record.status !== "uploaded" && record.status !== "failed" && record.status !== "ocr_required") {
        return null;
      }
      record.status = "processing";
      attempts.set(record.id, attemptId);
      return record;
    },
    async finish(documentId, attemptId, update) {
      const record = items.find((item) => item.id === documentId);
      if (!record || attempts.get(record.id) !== attemptId) return null;
      record.status = update.status;
      record.pageCount = update.pageCount;
      record.processing = update.processing;
      return record;
    },
  };

  const pages: PageRepository = {
    async replace(ownerId, documentId, attemptId, next) {
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = rows[index];
        if (row && row.ownerId === ownerId && row.documentId === documentId) rows.splice(index, 1);
      }
      for (const page of next) {
        rows.push({
          ownerId,
          documentId,
          attemptId,
          pageNumber: page.pageNumber,
          text: page.text,
          characterCount: page.characterCount,
          hasExtractableText: page.hasExtractableText,
        });
      }
      if (failReplace) throw new Error("insert failed");
    },
    async deleteOwned(ownerId, documentId) {
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = rows[index];
        if (row && row.ownerId === ownerId && row.documentId === documentId) rows.splice(index, 1);
      }
    },
    async deleteAttempt(ownerId, documentId, attemptId) {
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = rows[index];
        if (row && row.ownerId === ownerId && row.documentId === documentId && row.attemptId === attemptId) {
          rows.splice(index, 1);
        }
      }
    },
    async countAttempt(ownerId, documentId, attemptId) {
      return rows.filter(
        (row) => row.ownerId === ownerId && row.documentId === documentId && row.attemptId === attemptId,
      ).length;
    },
    async listOwned(ownerId, documentId, page, limit) {
      const owned = rows
        .filter((row) => row.ownerId === ownerId && row.documentId === documentId)
        .sort((left, right) => left.pageNumber - right.pageNumber);
      const start = (page - 1) * limit;
      return {
        items: owned.slice(start, start + limit).map((row) => ({
          pageNumber: row.pageNumber,
          text: row.text,
          characterCount: row.characterCount,
          hasExtractableText: row.hasExtractableText,
        })),
        total: owned.length,
      };
    },
  };

  return {
    store,
    documents,
    pages,
    items,
    rows,
    failNextReplace() {
      failReplace = true;
    },
  };
}

function incoming(body: Buffer): IncomingPdf {
  return {
    stream: Readable.from(body),
    originalname: "notes.pdf",
    mimetype: "application/pdf",
    exceededLimit: () => false,
  };
}

function depsFor(
  storage: MemoryStorage,
  library: ReturnType<typeof memoryLibrary>,
  readPdf?: PdfReader,
): ExtractionDeps {
  return {
    storage,
    documents: library.documents,
    pages: library.pages,
    maxBytes: 1024 * 1024,
    ...(readPdf ? { readPdf } : {}),
  };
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

describe("page text assembly", () => {
  it("keeps clause numbers and separates lines", () => {
    const text = assemblePageText([
      { str: "Clause 4.2 applies.", transform: [1, 0, 0, 1, 72, 700], hasEOL: true },
      { str: "Second line.", transform: [1, 0, 0, 1, 72, 686], hasEOL: false },
    ]);
    assert.equal(text, "Clause 4.2 applies.\nSecond line.");
  });

  it("treats whitespace as no extractable text", () => {
    assert.equal(assemblePageText([{ str: "   ", hasEOL: false }]), "");
  });
});

describe("pdf extraction service", () => {
  it("does not read a legacy local document as GridFS", async () => {
    const storage = new MemoryStorage();
    const library = memoryLibrary();
    const legacy = await library.store.create({
      ownerId: "a".repeat(24),
      originalName: "old.pdf",
      storedName: "local.pdf",
      mimeType: "application/pdf",
      size: 10,
      storageKey: "11111111-1111-4111-8111-111111111111.pdf",
      storageProvider: "local",
    });
    let reads = 0;
    await assert.rejects(
      () =>
        extractDocument(legacy.id, {
          ...depsFor(storage, library),
          readPdf: () => {
            reads += 1;
            return Promise.resolve({ pages: [] });
          },
        }),
      /has not been migrated/,
    );
    assert.equal(reads, 0);
    assert.equal(storage.getCalls, 0);
    assert.equal((await library.documents.findById(legacy.id))?.status, "uploaded");
  });

  it("marks a missing GridFS file as failed", async () => {
    const storage = new MemoryStorage();
    const library = memoryLibrary();
    const created = await library.store.create({
      ownerId: "a".repeat(24),
      originalName: "gone.pdf",
      storedName: "gone.pdf",
      mimeType: "application/pdf",
      size: 10,
      storageKey: "a".repeat(24),
      storageProvider: "gridfs",
    });
    await assert.rejects(
      () => extractDocument(created.id, depsFor(storage, library, async () => ({ pages: [] }))),
      /could not be found/,
    );
    const saved = await library.documents.findById(created.id);
    assert.equal(saved?.status, "failed");
    assert.match(saved?.processing?.message ?? "", /could not be found/);
  });

  it("cleans up partial page writes and records failure", async () => {
    const storage = new MemoryStorage();
    const library = memoryLibrary();
    library.failNextReplace();
    const deps = depsFor(storage, library, async () => ({
      pages: [
        { pageNumber: 1, text: "One" },
        { pageNumber: 2, text: "Two" },
      ],
    }));
    const created = await uploadDocument("a".repeat(24), incoming(textPdf), {
      storage,
      store: library.store,
      maxBytes: deps.maxBytes,
    });
    const result = await extractDocument(created.id, deps);
    assert.equal(result.status, "failed");
    assert.equal(library.rows.length, 0);
    assert.equal(storage.files.size, 1);
    assert.equal(Object.hasOwn(result, "storageKey"), false);
  });

  it("does not let a superseded attempt replace a newer result", async () => {
    const storage = new MemoryStorage();
    const library = memoryLibrary();
    const created = await uploadDocument("a".repeat(24), incoming(textPdf), {
      storage,
      store: library.store,
      maxBytes: 1024 * 1024,
    });
    const documents: ExtractionDocuments = {
      ...library.documents,
      async finish() {
        return null;
      },
    };
    await assert.rejects(
      () =>
        extractDocument(created.id, {
          ...depsFor(storage, library, async () => ({ pages: [{ pageNumber: 1, text: "Hello" }] })),
          documents,
        }),
      /superseded/,
    );
    assert.equal(library.rows.length, 0);
    assert.equal((await library.documents.findById(created.id))?.status, "processing");
  });

  it("rejects a second extraction while the first is still reading", async () => {
    const storage = new MemoryStorage();
    const library = memoryLibrary();
    const created = await uploadDocument("a".repeat(24), incoming(textPdf), {
      storage,
      store: library.store,
      maxBytes: 1024 * 1024,
    });
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = 0;
    const deps = depsFor(storage, library, async () => {
      started += 1;
      await gate;
      return { pages: [{ pageNumber: 1, text: "Hello" }] };
    });
    const first = extractDocument(created.id, deps);
    for (let attempt = 0; attempt < 10 && started === 0; attempt += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    await assert.rejects(() => extractDocument(created.id, deps), /already being processed/);
    release();
    const done = await first;
    assert.equal(done.status, "ready");
    assert.equal(started, 1);
  });

  it("returns an existing ready document without reading the PDF again", async () => {
    const storage = new MemoryStorage();
    const library = memoryLibrary();
    const created = await uploadDocument("a".repeat(24), incoming(textPdf), {
      storage,
      store: library.store,
      maxBytes: 1024 * 1024,
    });
    let reads = 0;
    const deps = depsFor(storage, library, async () => {
      reads += 1;
      return { pages: [{ pageNumber: 1, text: "Hello" }] };
    });
    await extractDocument(created.id, deps);
    const again = await extractDocument(created.id, deps);
    assert.equal(again.status, "ready");
    assert.equal(reads, 1);
  });
});

describe("document extraction routes", () => {
  it("extracts pages, hides storage ids, and deletes them with the document", async () => {
    const storage = new MemoryStorage();
    const library = memoryLibrary();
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
        store: library.store,
        pages: library.pages,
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
        maxBytes: 1024 * 1024,
        extraction: depsFor(storage, library),
      }),
    );
    app.use(errorHandler);
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const token = signAccessToken(accounts[0]!);
      const other = signAccessToken(accounts[1]!);
      const data = new FormData();
      data.append("file", new Blob([new Uint8Array(textPdf)], { type: "application/pdf" }), "Clause Notes.pdf");
      const uploaded = await fetch(`${base}/api/documents`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: data,
      });
      assert.equal(uploaded.status, 201);
      const uploadedBody = (await uploaded.json()) as { data: { document: { id: string; status: string } } };
      assert.equal(uploadedBody.data.document.status, "uploaded");
      const id = uploadedBody.data.document.id;

      const invalid = await fetch(`${base}/api/documents/not-an-id/process`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(invalid.status, 400);

      const denied = await fetch(`${base}/api/documents/${id}/process`, {
        method: "POST",
        headers: { Authorization: `Bearer ${other}` },
      });
      assert.equal(denied.status, 404);

      const processed = await fetch(`${base}/api/documents/${id}/process`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(processed.status, 200);
      const processedBody = (await processed.json()) as {
        data: { document: Record<string, unknown> & { processing: { pagesRequiringOcr: number[]; extractionVersion: string } } };
      };
      const document = processedBody.data.document;
      assert.equal(document.status, "ready");
      assert.equal(document.pageCount, 3);
      assert.equal(document.processing.extractionVersion, "1");
      assert.deepEqual(document.processing.pagesRequiringOcr, [3]);
      assert.equal(Object.hasOwn(document, "storageKey"), false);
      assert.equal(Object.hasOwn(document, "extractionAttemptId"), false);
      assert.equal(storage.files.size, 1);

      const hidden = await fetch(`${base}/api/documents/${id}/pages`, {
        headers: { Authorization: `Bearer ${other}` },
      });
      assert.equal(hidden.status, 404);
      assert.equal((await hidden.text()).includes("Clause 4.2"), false);

      const firstPage = await fetch(`${base}/api/documents/${id}/pages?limit=1`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const firstBody = (await firstPage.json()) as {
        data: { pages: { pageNumber: number; text: string }[]; total: number };
      };
      assert.equal(firstBody.data.total, 3);
      assert.equal(firstBody.data.pages.length, 1);
      assert.equal(firstBody.data.pages[0]?.pageNumber, 1);
      assert.equal(firstBody.data.pages[0]?.text, "Hello from page one");

      const secondPage = await fetch(`${base}/api/documents/${id}/pages?page=2&limit=1`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const secondBody = (await secondPage.json()) as { data: { pages: { pageNumber: number; text: string }[] } };
      assert.equal(secondBody.data.pages[0]?.pageNumber, 2);
      assert.equal(secondBody.data.pages[0]?.text, "Clause 4.2 applies.\nSecond line.");

      const status = await fetch(`${base}/api/documents/${id}/processing-status`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const statusBody = (await status.json()) as { message: string; data: { document: { status: string } } };
      assert.equal(status.status, 200);
      assert.equal(statusBody.message, "Processing status");
      assert.equal(statusBody.data.document.status, "ready");

      const removed = await fetch(`${base}/api/documents/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(removed.status, 200);
      assert.equal(library.rows.length, 0);
      assert.equal(storage.files.size, 0);
      const after = await fetch(`${base}/api/documents/${id}/pages`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(after.status, 404);
    } finally {
      await close(server);
    }
  });

  it("reports a scanned PDF instead of marking it ready", async () => {
    const storage = new MemoryStorage();
    const library = memoryLibrary();
    const accounts = [user("a".repeat(24))];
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
        store: library.store,
        pages: library.pages,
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
        maxBytes: 1024 * 1024,
        extraction: depsFor(storage, library),
      }),
    );
    app.use(errorHandler);
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const token = signAccessToken(accounts[0]!);
      const data = new FormData();
      data.append("file", new Blob([new Uint8Array(scannedPdf)], { type: "application/pdf" }), "Scan.pdf");
      const uploaded = await fetch(`${base}/api/documents`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: data,
      });
      const uploadedBody = (await uploaded.json()) as { data: { document: { id: string } } };
      const id = uploadedBody.data.document.id;
      const processed = await fetch(`${base}/api/documents/${id}/process`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = (await processed.json()) as {
        message: string;
        data: { document: { status: string; processing: { message: string } } };
      };
      assert.equal(body.data.document.status, "ocr_required");
      assert.equal(body.message, "Document needs OCR");
      assert.match(body.data.document.processing.message, /needs OCR/);
      const pages = await fetch(`${base}/api/documents/${id}/pages`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const pagesBody = (await pages.json()) as {
        data: { pages: { text: string; hasExtractableText: boolean; pageNumber: number }[] };
      };
      assert.equal(pagesBody.data.pages[0]?.pageNumber, 1);
      assert.equal(pagesBody.data.pages[0]?.text, "");
      assert.equal(pagesBody.data.pages[0]?.hasExtractableText, false);
      assert.equal(storage.files.size, 1);
    } finally {
      await close(server);
    }
  });

  it("keeps the original PDF when extraction fails", async () => {
    const storage = new MemoryStorage();
    const library = memoryLibrary();
    const accounts = [user("a".repeat(24))];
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
        store: library.store,
        pages: library.pages,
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
        maxBytes: 1024 * 1024,
        extraction: depsFor(storage, library),
      }),
    );
    app.use(errorHandler);
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const token = signAccessToken(accounts[0]!);
      const data = new FormData();
      data.append("file", new Blob([Buffer.from("%PDF-1.4\nnot-a-pdf\n%%EOF\n")], { type: "application/pdf" }), "Broken.pdf");
      const uploaded = await fetch(`${base}/api/documents`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: data,
      });
      const uploadedBody = (await uploaded.json()) as { data: { document: { id: string } } };
      const processed = await fetch(`${base}/api/documents/${uploadedBody.data.document.id}/process`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = (await processed.json()) as { data: { document: { status: string; processing: { message: string } } } };
      assert.equal(processed.status, 200);
      assert.equal(body.data.document.status, "failed");
      assert.match(body.data.document.processing.message, /could not be read/);
      assert.equal(library.rows.length, 0);
      assert.equal(storage.files.size, 1);
    } finally {
      await close(server);
    }
  });
});
