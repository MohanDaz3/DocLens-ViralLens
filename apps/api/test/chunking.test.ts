import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { describe, it } from "node:test";
import express from "express";
import mongoose from "mongoose";
import { DocumentChunkModel } from "../src/models/document-chunk.model";
import type { ChunkDocuments, ChunkPageSource, ChunkRepository, ChunkSourcePage, NewChunk } from "../src/modules/documents/chunking.types";
import { chunkDocument, type ChunkingDeps } from "../src/modules/documents/document-chunking.service";
import { deleteDocument } from "../src/modules/documents/documents.service";
import type { ChunkingSummary, StoredDocument } from "../src/modules/documents/documents.types";
import { createDocumentsRouter } from "../src/modules/documents/documents.routes";
import { chunkPageText } from "../src/modules/documents/text-chunker";
import { countTokens } from "../src/modules/documents/tokenizer";
import { errorHandler } from "../src/middleware/error-handler";
import { createRequireAuth } from "../src/middleware/require-auth";
import { signAccessToken } from "../src/modules/auth/token.service";
import type { SessionUser } from "../src/modules/auth/session.service";
import { HttpError } from "../src/utils/http-error";

const words = (text: string) => text.split(/\s+/).filter((word) => word.length > 0).length;
const small = { targetTokens: 6, overlapTokens: 2, minTokens: 2 };

function page(pageNumber: number, text: string, hasExtractableText = text.trim().length > 0): ChunkSourcePage {
  return {
    pageNumber,
    text,
    characterCount: text.length,
    hasExtractableText,
    extractionVersion: "1",
  };
}

describe("text chunking", () => {
  it("keeps a short page as one chunk", () => {
    const chunks = chunkPageText("Clause 4.2 applies.", small, words);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0]?.text, "Clause 4.2 applies.");
    assert.equal(chunks[0]?.tokenCount, 3);
  });

  it("counts tokens with the cl100k_base encoding", () => {
    assert.equal(countTokens("hello", "cl100k_base"), 1);
    assert.equal(countTokens("Hello world", "cl100k_base"), 2);
  });

  it("preserves sentence boundaries and clause numbers", () => {
    const chunks = chunkPageText("Clause 4.2 applies. Second line starts now today.", { targetTokens: 4, overlapTokens: 0, minTokens: 1 }, words);
    assert.equal(chunks[0]?.text, "Clause 4.2 applies.");
    assert.match(chunks[1]?.text ?? "", /^Second line starts/);
  });

  it("overlaps later chunks with the tail of the previous chunk", () => {
    const text = "Alpha one. Beta two. Gamma three. Delta four. Epsilon five.";
    const chunks = chunkPageText(text, small, words);
    assert.ok(chunks.length >= 2);
    assert.match(chunks[1]?.text ?? "", /^Gamma three\./);
    assert.match(chunks[0]?.text ?? "", /Gamma three\.$/);
  });

  it("does not split a word when a sentence is long", () => {
    const chunks = chunkPageText("one two SUPERCALIFRAGILISTIC three", { targetTokens: 2, overlapTokens: 0, minTokens: 1 }, words);
    assert.ok(chunks.some((chunk) => chunk.text.includes("SUPERCALIFRAGILISTIC")));
    for (const chunk of chunks) {
      if (chunk.text.includes("SUPER") || chunk.text.includes("CALI")) {
        assert.match(chunk.text, /SUPERCALIFRAGILISTIC/);
      }
    }
  });

  it("keeps a very short page and skips an empty one inside the service builder", async () => {
    const result = await runChunk([page(1, "Hi."), page(2, "", false), page(3, "A longer page with several words here.")]);
    assert.equal(result.document.chunking?.status, "ready");
    assert.equal(result.document.status, "ready");
    assert.deepEqual(result.rows.map((row) => row.pageNumber), [1, 3]);
    assert.equal(result.rows[0]?.chunkIndex, 0);
    assert.equal(result.document.chunking?.pagesSkipped, 1);
  });
});

describe("chunking service", () => {
  it("rejects a document that has not been extracted", async () => {
    const library = memoryChunks();
    library.seed(baseDocument({ status: "uploaded" }));
    await assert.rejects(() => chunkDocument(library.id, library.deps()), (error: unknown) => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.statusCode, 409);
      return true;
    });
    assert.equal(library.rows.length, 0);
  });

  it("rejects extraction that is still processing", async () => {
    const library = memoryChunks();
    library.seed(baseDocument({ status: "processing" }));
    await assert.rejects(() => chunkDocument(library.id, library.deps()), (error: unknown) => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.statusCode, 409);
      return true;
    });
  });

  it("stores one chunk index sequence per page", async () => {
    const library = memoryChunks();
    library.seed(baseDocument());
    library.usePages([
      page(1, "Alpha one. Beta two. Gamma three. Delta four."),
      page(2, "Page two starts here with enough words."),
    ]);
    const document = await chunkDocument(library.id, library.deps());
    assert.equal(document.chunking?.status, "ready");
    assert.equal(document.status, "ready");
    const pageOne = library.rows.filter((row) => row.pageNumber === 1);
    const pageTwo = library.rows.filter((row) => row.pageNumber === 2);
    assert.deepEqual(pageOne.map((row) => row.chunkIndex), pageOne.map((_row, index) => index));
    assert.equal(pageTwo[0]?.chunkIndex, 0);
    assert.equal(pageTwo[0]?.pageNumber, 2);
    assert.ok((document.chunking?.chunkCount ?? 0) === library.rows.length);
  });

  it("replaces chunks when chunking runs again", async () => {
    const library = memoryChunks();
    library.seed(baseDocument());
    library.usePages([page(1, "Alpha one. Beta two. Gamma three. Delta four.")]);
    await chunkDocument(library.id, library.deps());
    const first = library.rows.length;
    await chunkDocument(library.id, library.deps());
    assert.equal(library.rows.length, first);
    assert.equal(new Set(library.rows.map((row) => row.attemptId)).size, 1);
  });

  it("blocks a second chunking attempt while the first is running", async () => {
    const library = memoryChunks();
    library.seed(baseDocument());
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    library.pages = {
      async listAll() {
        await gate;
        return [page(1, "Alpha one. Beta two.")];
      },
    };
    const first = chunkDocument(library.id, library.deps());
    await new Promise((resolve) => setImmediate(resolve));
    await assert.rejects(() => chunkDocument(library.id, library.deps()), (error: unknown) => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.statusCode, 409);
      return true;
    });
    release();
    const document = await first;
    assert.equal(document.chunking?.status, "ready");
  });

  it("clears partial chunks and marks chunking failed without changing extraction", async () => {
    const library = memoryChunks();
    library.seed(baseDocument());
    library.usePages([page(1, "Alpha one. Beta two. Gamma three.")]);
    library.failReplace = true;
    const document = await chunkDocument(library.id, library.deps());
    assert.equal(document.status, "ready");
    assert.equal(document.chunking?.status, "failed");
    assert.match(document.chunking?.message ?? "", /could not be saved/);
    assert.equal(library.rows.length, 0);
  });

  it("does not let an old attempt overwrite a newer result", async () => {
    const library = memoryChunks();
    library.seed(baseDocument());
    library.usePages([page(1, "Alpha one.")]);
    library.supersede = true;
    await assert.rejects(() => chunkDocument(library.id, library.deps()), (error: unknown) => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.statusCode, 409);
      return true;
    });
    assert.equal(library.record?.chunking?.status, "processing");
    assert.equal(library.rows.length, 0);
  });

  it("fails cleanly when no page has text", async () => {
    const library = memoryChunks();
    library.seed(baseDocument({ status: "ocr_required" }));
    library.usePages([page(1, "", false)]);
    const document = await chunkDocument(library.id, library.deps());
    assert.equal(document.status, "ocr_required");
    assert.equal(document.chunking?.status, "failed");
    assert.match(document.chunking?.message ?? "", /no extractable text/);
    assert.equal(library.rows.length, 0);
  });

  it("removes chunk rows when the document is deleted", async () => {
    const library = memoryChunks();
    library.seed(baseDocument());
    library.usePages([page(1, "Alpha one.")]);
    await chunkDocument(library.id, library.deps());
    assert.ok(library.rows.length > 0);
    await deleteDocument(library.record!.ownerId, library.id, {
      storage: { provider: "gridfs", async save() { throw new Error("unused"); }, async get() { throw new Error("unused"); }, async delete() {} },
      store: library.store,
      chunks: library.chunks,
      pages: { async deleteOwned() {} },
    });
    assert.equal(library.rows.length, 0);
    assert.equal(library.record, undefined);
  });
});

describe("chunk routes", () => {
  it("prepares sections for the owner and hides them from another user", async () => {
    const library = memoryChunks();
    library.seed(baseDocument());
    library.usePages([page(1, "Alpha one. Beta two. Gamma three. Delta four."), page(2, "Second page words go here now.")]);
    const accounts = [user(library.record!.ownerId), user("b".repeat(24))];
    const app = express();
    app.use(
      "/api/documents",
      createDocumentsRouter({
        requireAuth: createRequireAuth({
          async findById(id) {
            return accounts.find((account) => account.id === id) ?? null;
          },
        }),
        storage: { provider: "gridfs", async save() { throw new Error("unused"); }, async get() { throw new Error("unused"); }, async delete() {} },
        store: library.store,
        chunks: library.chunks,
        chunking: library.deps(),
        maxBytes: 1024,
      }),
    );
    app.use(errorHandler);
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const token = signAccessToken(accounts[0]!);
      const other = signAccessToken(accounts[1]!);
      const invalid = await fetch(`${base}/api/documents/not-an-id/chunk`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(invalid.status, 400);

      const denied = await fetch(`${base}/api/documents/${library.id}/chunk`, {
        method: "POST",
        headers: { Authorization: `Bearer ${other}` },
      });
      assert.equal(denied.status, 404);

      const prepared = await fetch(`${base}/api/documents/${library.id}/chunk`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(prepared.status, 200);
      const body = (await prepared.json()) as {
        message: string;
        data: { document: { chunking: ChunkingSummary; status: string } & Record<string, unknown> };
      };
      assert.equal(body.message, "Sections prepared");
      assert.equal(body.data.document.status, "ready");
      assert.equal(body.data.document.chunking.status, "ready");
      assert.equal(Object.hasOwn(body.data.document, "chunkingAttemptId"), false);
      assert.equal(body.data.document.embedding, null);

      const hidden = await fetch(`${base}/api/documents/${library.id}/chunks`, {
        headers: { Authorization: `Bearer ${other}` },
      });
      assert.equal(hidden.status, 404);
      assert.equal((await hidden.text()).includes("Alpha one"), false);

      const listed = await fetch(`${base}/api/documents/${library.id}/chunks?limit=50`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const chunksBody = (await listed.json()) as {
        data: { chunks: { pageNumber: number; chunkIndex: number; text: string; tokenCount: number }[]; total: number };
      };
      assert.equal(chunksBody.data.total, library.rows.length);
      const ordered = [...chunksBody.data.chunks];
      const sorted = [...ordered].sort((left, right) => left.pageNumber - right.pageNumber || left.chunkIndex - right.chunkIndex);
      assert.deepEqual(ordered, sorted);
      assert.equal(ordered[0]?.pageNumber, 1);
      assert.equal(typeof ordered[0]?.tokenCount, "number");
      assert.equal(JSON.stringify(chunksBody).includes("chunkingAttemptId"), false);
      assert.equal(ordered.every((chunk) => !Object.hasOwn(chunk, "embedding") && !Object.hasOwn(chunk, "embeddingAttemptId")), true);

      const status = await fetch(`${base}/api/documents/${library.id}/chunking-status`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(status.status, 200);
      const statusBody = (await status.json()) as { data: { chunking: { status: string } } };
      assert.equal(statusBody.data.chunking.status, "ready");
    } finally {
      await close(server);
    }
  });
});

describe("Document chunk model", () => {
  it("requires chunk identity and hides the attempt and embedding", async () => {
    const chunk = new DocumentChunkModel({});
    const error = await chunk.validate().then(
      () => undefined,
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof mongoose.Error.ValidationError);
    assert.ok(error.errors.documentId);
    assert.ok(error.errors.pageNumber);
    assert.ok(error.errors.chunkIndex);
    assert.ok(error.errors.tokenCount);

    const saved = new DocumentChunkModel({
      documentId: new mongoose.Types.ObjectId(),
      owner: new mongoose.Types.ObjectId(),
      pageNumber: 1,
      chunkIndex: 0,
      text: "Clause 4.2 applies.",
      characterCount: 19,
      tokenCount: 4,
      extractionVersion: "1",
      chunkingVersion: "1",
      chunkingAttemptId: "attempt",
      embedding: [0.1, 0.2],
      embeddingAttemptId: "embed-attempt",
    });
    await saved.validate();
    assert.equal(saved.embeddingStatus, "pending");
    const json = saved.toJSON() as Record<string, unknown>;
    assert.equal(Object.hasOwn(json, "owner"), false);
    assert.equal(Object.hasOwn(json, "chunkingAttemptId"), false);
    assert.equal(Object.hasOwn(json, "embedding"), false);
    assert.equal(Object.hasOwn(json, "embeddingAttemptId"), false);
    assert.equal(mongoose.models.DocumentChunk, DocumentChunkModel);
  });

  it("indexes chunks by document, page, and owner", () => {
    const indexes = DocumentChunkModel.schema.indexes();
    assert.ok(
      indexes.some(
        ([fields, options]) =>
          fields.documentId === 1 &&
          fields.pageNumber === 1 &&
          fields.chunkIndex === 1 &&
          options.unique === true,
      ),
    );
    assert.ok(indexes.some(([fields]) => fields.documentId === 1 && fields.pageNumber === 1 && fields.chunkIndex === undefined));
    assert.ok(indexes.some(([fields]) => fields.owner === 1 && fields.documentId === 1));
  });
});

function user(id: string): SessionUser {
  const now = new Date(0);
  return {
    id,
    name: "Reader",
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

function baseDocument(overrides: Partial<StoredDocument> = {}): StoredDocument {
  return {
    id: "a".repeat(24),
    ownerId: "c".repeat(24),
    originalName: "notes.pdf",
    storedName: "notes.pdf",
    mimeType: "application/pdf",
    size: 10,
    storageKey: "d".repeat(24),
    storageProvider: "gridfs",
    status: "ready",
    pageCount: 1,
    processing: {
      totalPages: 1,
      pagesWithText: 1,
      pagesWithoutText: 0,
      totalCharacters: 10,
      extractionVersion: "1",
      pagesRequiringOcr: [],
      message: null,
    },
    chunking: null,
    embedding: null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    ...overrides,
  };
}

type Row = NewChunk & { ownerId: string; documentId: string; attemptId: string };

function memoryChunks() {
  let record: StoredDocument | undefined;
  let source: ChunkSourcePage[] = [page(1, "Alpha one. Beta two. Gamma three. Delta four.")];
  const rows: Row[] = [];
  let failReplace = false;
  let supersede = false;
  let currentAttempt = "";
  let pages: ChunkPageSource = {
    async listAll() {
      return source;
    },
  };

  const documents: ChunkDocuments = {
    async findById(documentId) {
      return record?.id === documentId ? record : null;
    },
    async claim(documentId, attemptId, chunking) {
      if (!record || record.id !== documentId) return null;
      if (record.status !== "ready" && record.status !== "ocr_required") return null;
      if (record.chunking?.status === "processing") return null;
      record.chunking = chunking;
      currentAttempt = attemptId;
      return record;
    },
    async finish(documentId, attemptId, chunking) {
      if (!record || record.id !== documentId || currentAttempt !== attemptId) return null;
      if (supersede) return null;
      record.chunking = chunking;
      return record;
    },
  };

  const chunks: ChunkRepository = {
    async replace(ownerId, documentId, attemptId, next) {
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = rows[index];
        if (row && row.ownerId === ownerId && row.documentId === documentId) rows.splice(index, 1);
      }
      if (failReplace) throw new Error("insert failed");
      for (const chunk of next) {
        rows.push({ ...chunk, ownerId, documentId, attemptId });
      }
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
      return rows.filter((row) => row.ownerId === ownerId && row.documentId === documentId && row.attemptId === attemptId).length;
    },
    async listOwned(ownerId, documentId, pageNumber, limit) {
      const owned = rows
        .filter((row) => row.ownerId === ownerId && row.documentId === documentId)
        .sort((left, right) => left.pageNumber - right.pageNumber || left.chunkIndex - right.chunkIndex);
      return { items: owned.slice((pageNumber - 1) * limit, pageNumber * limit), total: owned.length };
    },
  };

  const store = {
    async create() {
      throw new Error("unused");
    },
    async list() {
      return { items: record ? [record] : [], total: record ? 1 : 0 };
    },
    async findOwned(ownerId: string, documentId: string) {
      return record && record.ownerId === ownerId && record.id === documentId ? record : null;
    },
    async findByName() {
      return null;
    },
    async removeOwned(ownerId: string, documentId: string) {
      if (!record || record.ownerId !== ownerId || record.id !== documentId) return null;
      const removed = record;
      record = undefined;
      return removed;
    },
  };

  return {
    get id() {
      return record?.id ?? "";
    },
    get record() {
      return record;
    },
    get rows() {
      return rows;
    },
    set failReplace(value: boolean) {
      failReplace = value;
    },
    set supersede(value: boolean) {
      supersede = value;
    },
    set pages(value: ChunkPageSource) {
      pages = value;
    },
    chunks,
    store,
    seed(next: StoredDocument) {
      record = next;
    },
    usePages(next: ChunkSourcePage[]) {
      source = next;
    },
    deps(): ChunkingDeps {
      return {
        documents,
        pages,
        chunks,
        options: { ...small, encoding: "cl100k_base", countTokens: (text) => words(text) },
      };
    },
  };
}

async function runChunk(pages: ChunkSourcePage[]) {
  const library = memoryChunks();
  library.seed(baseDocument());
  library.usePages(pages);
  const document = await chunkDocument(library.id, library.deps());
  return { document, rows: library.rows };
}

type AddressInfo = { port: number };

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
