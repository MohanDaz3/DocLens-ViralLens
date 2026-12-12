import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { before, describe, it } from "node:test";
import mongoose from "mongoose";
import { env } from "../../../src/config/env";
import { collectReadiness } from "../../../src/diagnostics/collect-readiness";
import type { ReadinessReport } from "../../../src/diagnostics/readiness";
import { NORTHSTAR_PAGES, NORTHSTAR_QUESTION_TEXT } from "../../fixtures/northstar-policy";
import { api, openLiveClient, uploadNorthstar, waitForIndexedEmbeddings, type LiveClient } from "./session";

const enabled = process.env.ENABLE_LIVE_INTEGRATION_TESTS === "true";

describe("live document workflow", { skip: enabled ? false : "ENABLE_LIVE_INTEGRATION_TESTS is not true. No live call was made." }, () => {
  let blocked = "";
  let client: LiveClient | null = null;

  before(async () => {
    const report = await collectReadiness();
    process.stdout.write(`${JSON.stringify(publicReport(report))}\n`);
    blocked = blockReason(report);
  });

  it("runs upload, extraction, embeddings, search, and answer generation on one fictional PDF", async (t) => {
    if (blocked) {
      t.skip(blocked);
      return;
    }
    client = await openLiveClient();
    try {
      const documentId = await uploadNorthstar(client);
      const uploaded = await api(client.baseUrl, `/api/documents/${documentId}`, client.account.token);
      assert.equal(uploaded.status, 200);
      assert.equal(read(uploaded.body, "data", "document", "id"), documentId);

      const processed = await api(client.baseUrl, `/api/documents/${documentId}/process`, client.account.token, {});
      assert.equal(processed.status, 200);
      assert.equal(read(processed.body, "data", "document", "status"), "ready");
      assert.equal(read(processed.body, "data", "document", "pageCount"), NORTHSTAR_PAGES.length);
      const pages = await api(client.baseUrl, `/api/documents/${documentId}/pages`, client.account.token);
      const pageRows = readArray(pages.body, "data", "pages");
      assert.equal(pageRows.length, NORTHSTAR_PAGES.length);
      pageRows.forEach((page, index) => {
        assert.equal(page.pageNumber, index + 1);
        assert.equal(String(page.text).includes(marker(index)), true);
      });

      const chunked = await api(client.baseUrl, `/api/documents/${documentId}/chunk`, client.account.token, {});
      assert.equal(chunked.status, 200);
      assert.equal(read(chunked.body, "data", "document", "chunking", "status"), "ready");
      const chunks = await api(client.baseUrl, `/api/documents/${documentId}/chunks`, client.account.token);
      const chunkRows = readArray(chunks.body, "data", "chunks");
      assert.equal(chunkRows.length >= NORTHSTAR_PAGES.length, true);
      for (const chunk of chunkRows) {
        const pageNumber = Number(chunk.pageNumber);
        NORTHSTAR_PAGES.forEach((_, index) => {
          if (index + 1 !== pageNumber) assert.equal(String(chunk.text).includes(marker(index)), false);
        });
      }

      const embedStarted = Date.now();
      const embedded = await api(client.baseUrl, `/api/documents/${documentId}/embed`, client.account.token, {});
      const embedMs = Date.now() - embedStarted;
      assert.equal(embedded.status, 200);
      assert.equal(read(embedded.body, "data", "embedding", "model"), "gemini-embedding-001");
      assert.equal(read(embedded.body, "data", "embedding", "dimensions"), 768);
      assert.equal(read(embedded.body, "data", "embedding", "status"), "ready");
      const firstHash = await embeddingHash(documentId, client.account.ownerId);
      const again = await api(client.baseUrl, `/api/documents/${documentId}/embed`, client.account.token, {});
      assert.equal(again.status, 200);
      assert.equal(await embeddingHash(documentId, client.account.ownerId), firstHash);

      const indexWaitMs = await waitForIndexedEmbeddings(documentId, client.account.ownerId);
      const question = NORTHSTAR_QUESTION_TEXT["meal-limit"] ?? "";
      const searchStarted = Date.now();
      const search = await api(client.baseUrl, `/api/documents/${documentId}/search`, client.account.token, { query: question });
      const searchMs = Date.now() - searchStarted;
      assert.equal(search.status, 200);
      const hits = readArray(search.body, "data", "results");
      assert.equal(hits.length > 0, true);
      for (const hit of hits) {
        assert.equal(hit.documentId, documentId);
        assert.equal(Number.isFinite(Number(hit.score)), true);
        assert.equal(Number(hit.pageNumber) >= 1, true);
      }
      assert.equal(JSON.stringify(search.body).includes(client.account.ownerId), false);
      assert.equal(JSON.stringify(search.body).includes("\"embedding\""), false);

      const other = await client.registerOther();
      const denied = await api(client.baseUrl, `/api/documents/${documentId}/ask`, other.token, { question });
      assert.equal(denied.status, 404);

      const asked = await api(client.baseUrl, `/api/documents/${documentId}/ask`, client.account.token, { question });
      assert.equal(asked.status, 200);
      const sources = readArray(asked.body, "data", "sources");
      const hitIds = new Set(hits.map((hit) => String(hit.id)));
      for (const source of sources) {
        assert.equal(hitIds.has(String(source.chunkId)), true);
        const stored = hits.find((hit) => hit.id === source.chunkId);
        assert.equal(source.pageNumber, stored?.pageNumber);
      }
      assert.equal(JSON.stringify(asked.body).includes("\"embedding\""), false);
      assert.equal(typeof read(asked.body, "data", "answer") === "string", true);
      process.stdout.write(`${JSON.stringify({ live: true, embedMs, indexWaitMs, searchMs, askStatus: asked.status, sourceCount: sources.length })}\n`);
    } finally {
      await client.close();
      client = null;
    }
  });
});

function publicReport(report: ReadinessReport) {
  return {
    mongodb: report.mongodb.status,
    database: report.mongodb.database,
    documentChunks: report.documentChunks.status,
    gridfs: report.gridfs.status,
    gemini: report.gemini.status,
    embeddingModel: report.gemini.embeddingModel,
    generationModel: report.gemini.generationModel,
    vectorIndex: report.vectorIndex.status,
    indexActive: report.vectorIndex.active,
    indexDefinition: report.vectorIndex.definition,
  };
}

function blockReason(report: ReadinessReport): string {
  const missing: string[] = [];
  if (report.mongodb.status !== "ready") missing.push("MongoDB");
  if (report.gridfs.status !== "ready") missing.push("GridFS");
  if (report.gemini.status !== "ready") missing.push("Gemini configuration");
  if (report.vectorIndex.status !== "ready") missing.push(`Atlas index ${env.VECTOR_SEARCH_INDEX} (${report.vectorIndex.detail})`);
  if (missing.length === 0) return "";
  return `Skipped. Not ready: ${missing.join(", ")}. No mock result was substituted.`;
}

function marker(index: number): string {
  const sentence = NORTHSTAR_PAGES[index] ?? "";
  return sentence.slice(0, 24);
}

async function embeddingHash(documentId: string, ownerId: string): Promise<string> {
  const rows = await mongoose.connection.collection("documentChunks").find(
    { documentId: new mongoose.Types.ObjectId(documentId), owner: new mongoose.Types.ObjectId(ownerId) },
    { projection: { embedding: 1, embeddingStatus: 1 } },
  ).toArray();
  assert.equal(rows.length > 0, true);
  const hash = createHash("sha256");
  for (const row of rows) {
    const vector = row.embedding;
    assert.equal(row.embeddingStatus, "ready");
    assert.equal(Array.isArray(vector), true);
    assert.equal(vector.length, 768);
    for (const value of vector) assert.equal(Number.isFinite(value), true);
    hash.update(Buffer.from(new Float64Array(vector).buffer));
  }
  return hash.digest("hex");
}

function read(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!current || typeof current !== "object" || !(key in current)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function readArray(value: unknown, ...path: string[]): Record<string, unknown>[] {
  const found = read(value, ...path);
  if (!Array.isArray(found)) return [];
  return found.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object");
}
