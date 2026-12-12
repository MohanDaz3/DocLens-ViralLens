import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  beginConversationSend,
  cancelConversationDelete,
  completeConversationSend,
  conversationMessageBody,
  failConversationSend,
  recordFailedSend,
  idleConversation,
  openConversation,
  requestConversationDelete,
  showConversations,
  updateConversationDraft,
  type ConversationMessage,
} from "./conversation";

const documentId = "a".repeat(24);

describe("conversation view", () => {
  it("starts a send once and keeps the request id after a failure", () => {
    const opened = openConversation(showConversations(null, documentId, [{ id: "c1", title: "Policy", lastMessageAt: "2026-12-11T12:00:00.000Z" }]), documentId, "c1", []);
    const drafted = updateConversationDraft(opened, documentId, "  meal limit  ");
    const started = beginConversationSend(drafted, documentId, "request-1");
    assert.equal(started.ok, true);
    if (!started.ok) return;
    assert.equal(started.question, "meal limit");
    assert.equal(started.session.sending, true);
    assert.equal(beginConversationSend(started.session, documentId, "request-2").ok, false);
    const failed = failConversationSend(started.session, documentId, "Answer generation is being rate limited. Try again shortly.");
    assert.equal(failed.requestId, "request-1");
    assert.equal(failed.error?.includes("rate limited"), true);
    const retry = beginConversationSend(updateConversationDraft(failed, documentId, "meal limit"), documentId, "request-9");
    assert.equal(retry.ok, true);
    if (!retry.ok) return;
    assert.equal(retry.requestId, "request-1");
  });

  it("clears the request id after a completed answer and asks before deleting", () => {
    const opened = openConversation(idleConversation(documentId), documentId, "c1", []);
    const started = beginConversationSend(updateConversationDraft(opened, documentId, "lodging"), documentId, "request-1");
    assert.equal(started.ok, true);
    if (!started.ok) return;
    const done = completeConversationSend(started.session, documentId, [{
      id: "m1",
      requestId: "request-1",
      role: "assistant",
      content: "Lodging is 180 dollars.",
      citations: [{ chunkId: "e".repeat(24), pageNumber: 2, excerpt: "Lodging is 180 dollars." }],
      status: "completed",
      failureCategory: null,
      insufficientContext: false,
      clarification: false,
    }], [{ id: "c1", title: "lodging", lastMessageAt: "2026-12-11T12:00:00.000Z" }]);
    assert.equal(done.requestId, null);
    assert.equal(done.messages[0]?.citations[0]?.pageNumber, 2);
    assert.equal(done.sending, false);
    const confirming = requestConversationDelete(done, documentId);
    assert.equal(confirming.confirmDelete, true);
    assert.equal(cancelConversationDelete(confirming, documentId).confirmDelete, false);
  });

  it("reuses a failed request after reload only when the question matches", () => {
    const failed: ConversationMessage = {
      id: "a1",
      requestId: "request-1",
      role: "assistant",
      content: "",
      citations: [],
      status: "failed",
      failureCategory: "interrupted",
      insufficientContext: false,
      clarification: false,
    };
    const user: ConversationMessage = {
      id: "u1",
      requestId: "request-1",
      role: "user",
      content: "meal limit",
      citations: [],
      status: "completed",
      failureCategory: null,
      insufficientContext: false,
      clarification: false,
    };
    const reopened = openConversation(idleConversation(documentId), documentId, "c1", [user, failed]);
    assert.equal(reopened.requestId, null);
    assert.equal(conversationMessageBody(failed).text.includes("interrupted"), true);
    assert.equal(conversationMessageBody(failed).showCitations, false);
    assert.equal(conversationMessageBody({ ...failed, status: "pending", failureCategory: null }).text.includes("Answering"), true);
    const same = beginConversationSend(updateConversationDraft(reopened, documentId, "meal limit"), documentId, "request-9");
    assert.equal(same.ok, true);
    if (!same.ok) return;
    assert.equal(same.requestId, "request-1");
    const different = beginConversationSend(updateConversationDraft(reopened, documentId, "lodging"), documentId, "request-9");
    assert.equal(different.ok, true);
    if (!different.ok) return;
    assert.equal(different.requestId, "request-9");
  });

  it("keeps provider timeout and unavailable errors on the session", () => {
    const opened = openConversation(idleConversation(documentId), documentId, "c1", []);
    const started = beginConversationSend(updateConversationDraft(opened, documentId, "meal limit"), documentId, "request-1");
    assert.equal(started.ok, true);
    if (!started.ok) return;
    const timeout = recordFailedSend(failConversationSend(started.session, documentId, "The answer timed out. Try again."), documentId);
    assert.equal(timeout.error, "The answer timed out. Try again.");
    assert.equal(timeout.messages.filter((message) => message.status === "failed").length, 1);
    assert.equal(recordFailedSend(timeout, documentId).messages.length, timeout.messages.length);
    const unavailable = failConversationSend({ ...started.session, sending: true }, documentId, "The answer could not be generated.");
    assert.equal(unavailable.error, "The answer could not be generated.");
    assert.equal(unavailable.requestId, "request-1");
  });

  it("rejects an empty question before a request", () => {
    const opened = openConversation(idleConversation(documentId), documentId, "c1", []);
    const started = beginConversationSend(opened, documentId, "request-1");
    assert.equal(started.ok, false);
    assert.equal(started.session.error, "Enter a question about this document.");
  });
});
