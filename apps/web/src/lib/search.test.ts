import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  completeSearch,
  failSearch,
  idleSearch,
  searchView,
  startSearch,
  updateDraft,
  visibleSearch,
  type SearchPayload,
} from "./search";

const documentId = "a".repeat(24);
const ready = { status: "ready", embeddedChunks: 2 };

describe("semantic search view", () => {
  it("shows a loading state and ignores a second submit", () => {
    const drafted = updateDraft(null, documentId, "  refund policy  ");
    const started = startSearch(drafted, documentId);
    assert.equal(started.ok, true);
    if (!started.ok) return;
    const view = searchView(started.session, documentId, ready);
    assert.equal(started.query, "refund policy");
    assert.equal(view.searching, true);
    assert.equal(view.buttonDisabled, true);
    assert.equal(view.lines.length, 0);
    const again = startSearch(started.session, documentId);
    assert.equal(again.ok, false);
    assert.equal(again.session.searching, true);
  });

  it("rejects an empty or oversized question before a request", () => {
    const started = startSearch(updateDraft(null, documentId, "   "), documentId);
    assert.equal(started.ok, false);
    const view = searchView(started.session, documentId, ready);
    assert.equal(view.searching, false);
    assert.equal(view.error, "Enter a question about this document.");
    assert.equal(view.lines.length, 0);
    const oversized = startSearch(updateDraft(null, documentId, "a".repeat(2001)), documentId);
    assert.equal(oversized.ok, false);
    assert.equal(oversized.session.error, "That question is too long.");
    assert.equal(oversized.session.searching, false);
  });

  it("renders matching sections with the highest score first", () => {
    const started = startSearch(updateDraft(null, documentId, "refunds"), documentId);
    assert.equal(started.ok, true);
    if (!started.ok) return;
    const payload: SearchPayload = {
      documentId,
      query: "refunds",
      count: 2,
      partial: false,
      message: null,
      results: [
        hit("low", 1, 0, "Earlier mention", 0.42),
        hit("high", 3, 1, "Refunds are allowed within 30 days.", 0.91),
      ],
    };
    const done = completeSearch(started.session, documentId, payload);
    const view = searchView(done, documentId, ready);
    assert.equal(view.searching, false);
    assert.equal(view.error, null);
    assert.equal(view.empty, false);
    assert.equal(view.lines[0]?.page, "Page 3");
    assert.equal(view.lines[0]?.text, "Refunds are allowed within 30 days.");
    assert.equal(view.lines[0]?.score, "91% match");
    assert.equal(view.lines[1]?.page, "Page 1");
    assert.equal(view.lines[1]?.score, "42% match");
  });

  it("keeps the error and stops the loading state", () => {
    const started = startSearch(updateDraft(null, documentId, "refunds"), documentId);
    assert.equal(started.ok, true);
    if (!started.ok) return;
    const failed = failSearch(started.session, documentId, "Vector search is not available.");
    const view = searchView(failed, documentId, ready);
    assert.equal(view.searching, false);
    assert.equal(view.buttonDisabled, false);
    assert.equal(view.error, "Vector search is not available.");
    assert.equal(view.lines.length, 0);
  });

  it("clears the question and results when another document is selected", () => {
    const started = startSearch(updateDraft(null, documentId, "refunds"), documentId);
    assert.equal(started.ok, true);
    if (!started.ok) return;
    const done = completeSearch(started.session, documentId, {
      documentId,
      query: "refunds",
      count: 1,
      partial: false,
      message: null,
      results: [hit("only", 2, 0, "Stored section", 0.8)],
    });
    const otherId = "b".repeat(24);
    const view = searchView(done, otherId, ready);
    assert.equal(view.draft, "");
    assert.equal(view.searching, false);
    assert.equal(view.error, null);
    assert.equal(view.lines.length, 0);
    assert.equal(visibleSearch(done, documentId).result?.results[0]?.text, "Stored section");
    assert.equal(idleSearch(otherId).result, null);
  });

  it("shows search only when embeddings can be queried", () => {
    assert.equal(searchView(null, documentId, null).visible, false);
    assert.equal(searchView(null, documentId, { status: "pending", embeddedChunks: 0 }).visible, false);
    assert.equal(searchView(null, documentId, { status: "processing", embeddedChunks: 1 }).visible, false);
    assert.equal(searchView(null, documentId, { status: "failed", embeddedChunks: 0 }).visible, false);
    const partial = searchView(null, documentId, { status: "failed", embeddedChunks: 1 });
    assert.equal(partial.visible, true);
    assert.equal(partial.partialNote, "Some sections are not embedded yet. Search uses the sections that are ready.");
    assert.equal(searchView(null, documentId, ready).visible, true);
  });
});

function hit(id: string, pageNumber: number, chunkIndex: number, text: string, score: number) {
  return {
    id,
    documentId,
    pageNumber,
    chunkIndex,
    text,
    tokenCount: 12,
    score,
  };
}
