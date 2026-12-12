import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { askView, completeAsk, failAsk, startAsk, updateAskDraft, type AnswerPayload } from "./qa";

const documentId = "a".repeat(24);
const ready = { status: "ready", embeddedChunks: 1 };

describe("question answering view", () => {
  it("shows a thinking state and ignores a second submit", () => {
    const drafted = updateAskDraft(null, documentId, "  refund policy  ");
    const started = startAsk(drafted, documentId);
    assert.equal(started.ok, true);
    if (!started.ok) return;
    const view = askView(started.session, documentId, ready);
    assert.equal(started.question, "refund policy");
    assert.equal(view.asking, true);
    assert.equal(view.buttonDisabled, true);
    assert.equal(view.answer, null);
    const again = startAsk(started.session, documentId);
    assert.equal(again.ok, false);
  });

  it("rejects an empty question before a request", () => {
    const started = startAsk(updateAskDraft(null, documentId, "   "), documentId);
    assert.equal(started.ok, false);
    const view = askView(started.session, documentId, ready);
    assert.equal(view.asking, false);
    assert.equal(view.error, "Enter a question about this document.");
    const oversized = startAsk(updateAskDraft(null, documentId, "a".repeat(2001)), documentId);
    assert.equal(oversized.ok, false);
    assert.equal(oversized.session.error, "That question is too long.");
  });

  it("renders the answer and page citations", () => {
    const started = startAsk(updateAskDraft(null, documentId, "refunds"), documentId);
    assert.equal(started.ok, true);
    if (!started.ok) return;
    const payload: AnswerPayload = {
      documentId,
      question: "refunds",
      answer: "Refunds are allowed within 30 days.",
      insufficientContext: false,
      sources: [
        { chunkId: "e".repeat(24), pageNumber: 2, chunkIndex: 1, excerpt: "Refunds are allowed within 30 days." },
      ],
      model: "gemini-3.8-flash",
      usage: null,
      partialRetrieval: false,
    };
    const view = askView(completeAsk(started.session, documentId, payload), documentId, ready);
    assert.equal(view.asking, false);
    assert.equal(view.answer, "Refunds are allowed within 30 days.");
    assert.equal(view.citations[0]?.page, "Page 2");
    assert.equal(view.citations[0]?.excerpt, "Refunds are allowed within 30 days.");
    assert.equal(view.insufficient, false);
  });

  it("shows an insufficient answer and a partial-retrieval warning", () => {
    const started = startAsk(updateAskDraft(null, documentId, "refunds"), documentId);
    assert.equal(started.ok, true);
    if (!started.ok) return;
    const view = askView(
      completeAsk(started.session, documentId, {
        documentId,
        question: "refunds",
        answer: "The document does not provide enough information to answer that.",
        insufficientContext: true,
        sources: [],
        model: "gemini-3.8-flash",
        usage: null,
        partialRetrieval: true,
      }),
      documentId,
      ready,
    );
    assert.equal(view.insufficient, true);
    assert.match(view.partialWarning ?? "", /not embedded yet/);
    assert.equal(view.citations.length, 0);
  });

  it("keeps the error and clears it when another document is opened", () => {
    const started = startAsk(updateAskDraft(null, documentId, "refunds"), documentId);
    assert.equal(started.ok, true);
    if (!started.ok) return;
    const failed = failAsk(started.session, documentId, "Answer generation is not configured.");
    assert.equal(askView(failed, documentId, ready).error, "Answer generation is not configured.");
    assert.equal(askView(failed, documentId, ready).asking, false);
    const other = askView(failed, "b".repeat(24), ready);
    assert.equal(other.draft, "");
    assert.equal(other.answer, null);
    assert.equal(other.error, null);
    assert.equal(other.citations.length, 0);
  });

  it("hides the section until embeddings can be used", () => {
    assert.equal(askView(null, documentId, null).visible, false);
    assert.equal(askView(null, documentId, { status: "pending", embeddedChunks: 0 }).visible, false);
    assert.equal(askView(null, documentId, ready).visible, true);
  });
});
