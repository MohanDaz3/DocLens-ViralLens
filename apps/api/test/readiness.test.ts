import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { databaseNameFromUri, inspectGemini, inspectVectorIndex } from "../src/diagnostics/readiness";

const vector = {
  type: "vector",
  path: "embedding",
  numDimensions: 768,
  similarity: "cosine",
};

describe("infrastructure readiness", () => {
  it("accepts an active index only when the vector definition matches", () => {
    const ready = inspectVectorIndex([
      {
        name: "documentChunks_vector",
        status: "READY",
        latestDefinition: {
          fields: [vector, { type: "filter", path: "owner" }, { type: "filter", path: "documentId" }],
        },
      },
    ], "documentChunks_vector");
    assert.equal(ready.status, "ready");
    assert.equal(ready.existence, "verified");
    assert.equal(ready.active, "verified");
    assert.equal(ready.definition, "verified");
  });

  it("does not treat a named index as configured when the definition differs", () => {
    const wrong = inspectVectorIndex([
      {
        name: "documentChunks_vector",
        status: "ACTIVE",
        latestDefinition: { fields: [{ ...vector, numDimensions: 1536, similarity: "euclidean" }] },
      },
    ], "documentChunks_vector");
    assert.equal(wrong.status, "misconfigured");
    assert.equal(wrong.definition, "mismatch");
  });

  it("separates a missing index from an index whose definition was not returned", () => {
    const missing = inspectVectorIndex([], "documentChunks_vector");
    assert.equal(missing.status, "missing");
    const unverified = inspectVectorIndex([{ name: "documentChunks_vector", status: "READY" }], "documentChunks_vector");
    assert.equal(unverified.existence, "verified");
    assert.equal(unverified.active, "verified");
    assert.equal(unverified.definition, "not_independently_verified");
    const skipped = inspectVectorIndex(null, "documentChunks_vector");
    assert.equal(skipped.status, "not_checked");
  });

  it("checks Gemini configuration without describing a credential", () => {
    const missing = inspectGemini({
      keyConfigured: false,
      embeddingModel: "gemini-embedding-001",
      dimensions: 768,
      generationModel: "gemini-3.8-flash",
      embeddingProviderReady: false,
      generationProviderReady: false,
    });
    assert.equal(missing.status, "missing");
    assert.equal(JSON.stringify(missing).includes("AQ."), false);
    const ready = inspectGemini({
      keyConfigured: true,
      embeddingModel: "gemini-embedding-001",
      dimensions: 768,
      generationModel: "gemini-3.8-flash",
      embeddingProviderReady: true,
      generationProviderReady: true,
    });
    assert.equal(ready.status, "ready");
    assert.equal(ready.detail.includes("No generation request"), true);
    assert.equal(databaseNameFromUri("mongodb+srv://user:secret-password@cluster.example.mongodb.net/doculens"), "doculens");
  });
});
