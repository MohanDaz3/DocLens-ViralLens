import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CLARIFICATION, DOCUMENT_GAP, numbersSupported, standaloneRetrievalQuery } from "../src/modules/conversations/conversation.context";
import {
  createConversation,
  deleteConversation,
  getConversation,
  listConversations,
  submitConversationMessage,
  type ConversationDeps,
} from "../src/modules/conversations/conversation.service";
import type { ConversationRecord, ConversationStore, MessageDraft, MessageRecord } from "../src/modules/conversations/conversation.types";
import type { StoredDocument } from "../src/modules/documents/documents.types";
import type { QaDeps } from "../src/modules/qa/qa.service";
import type { RetrievalHit } from "../src/modules/retrieval/retrieval.types";
import { HttpError } from "../src/utils/http-error";

const ownerId = "c".repeat(24);
const otherOwnerId = "b".repeat(24);
const documentId = "a".repeat(24);
const chunkId = "e".repeat(24);
const now = new Date("2026-12-11T12:00:00.000Z");

describe("conversation context", () => {
  it("rewrites a follow-up without treating an earlier answer as the query", () => {
    const resolved = standaloneRetrievalQuery("what about lodging?", ["What is the daily meal limit?"]);
    assert.equal(resolved.ambiguous, false);
    assert.match(resolved.query, /daily meal limit/);
    assert.match(resolved.query, /lodging/);
    assert.equal(standaloneRetrievalQuery("and?", ["What is the daily meal limit?"]).ambiguous, true);
    assert.equal(numbersSupported("The limit is 45 dollars.", "Daily meals are 45 dollars."), true);
    assert.equal(numbersSupported("The limit is 999 dollars.", "Daily meals are 45 dollars."), false);
  });
});

describe("conversation service", () => {
  it("creates, lists, paginates, and hides another user's conversation", async () => {
    const library = harness();
    const created = await createConversation({ ownerId, documentId, title: "Policy" }, library.deps);
    assert.equal(created.title, "Policy");
    const listed = await listConversations({ ownerId, documentId, page: 1, limit: 20 }, library.deps);
    assert.equal(listed.total, 1);
    await assert.rejects(
      () => listConversations({ ownerId: otherOwnerId, documentId, page: 1, limit: 20 }, library.deps),
      (error: unknown) => error instanceof HttpError && error.statusCode === 404,
    );
    await assert.rejects(
      () => getConversation({ ownerId: otherOwnerId, conversationId: created.id, page: 1, limit: 20 }, library.deps),
      (error: unknown) => error instanceof HttpError && error.statusCode === 404,
    );
    await submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-1" }, library.deps);
    await submitConversationMessage({ ownerId, conversationId: created.id, question: "What is lodging?", requestId: "request-2" }, library.deps);
    const page = await getConversation({ ownerId, conversationId: created.id, page: 1, limit: 2 }, library.deps);
    assert.equal(page.total, 4);
    assert.equal(page.messages.length, 2);
    await deleteConversation({ ownerId, conversationId: created.id }, library.deps);
    await assert.rejects(
      () => getConversation({ ownerId, conversationId: created.id, page: 1, limit: 20 }, library.deps),
      (error: unknown) => error instanceof HttpError && error.statusCode === 404,
    );
  });

  it("retrieves a follow-up from the document and ignores an earlier assistant claim", async () => {
    const library = harness();
    const created = await createConversation({ ownerId, documentId, title: null }, library.deps);
    await submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the daily meal limit?", requestId: "request-1" }, library.deps);
    library.hits = [hit("Lodging is 180 dollars a night.")];
    library.answer = "Nightly lodging is 180 dollars.";
    const turn = await submitConversationMessage({
      ownerId,
      conversationId: created.id,
      question: "what about lodging?",
      requestId: "request-2",
    }, library.deps);
    assert.match(library.queries.at(-1) ?? "", /daily meal limit/);
    assert.equal((library.queries.at(-1) ?? "").includes("45"), false);
    assert.match(library.history.at(-1) ?? "", /45/);
    assert.equal(turn.assistant.content.includes("180"), true);
    assert.equal(turn.assistant.citations[0]?.pageNumber, 2);
    assert.equal(turn.assistant.citations[0]?.chunkId, chunkId);
  });

  it("asks for clarification and does not call Gemini when the follow-up is too vague", async () => {
    const library = harness();
    const created = await createConversation({ ownerId, documentId, title: null }, library.deps);
    await submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the daily meal limit?", requestId: "request-1" }, library.deps);
    const before = library.generations;
    const turn = await submitConversationMessage({ ownerId, conversationId: created.id, question: "and?", requestId: "request-2" }, library.deps);
    assert.equal(library.generations, before);
    assert.equal(turn.assistant.clarification, true);
    assert.equal(turn.assistant.content, CLARIFICATION);
    assert.equal(turn.assistant.insufficientContext, false);
  });

  it("does not generate when retrieval is empty and does not keep an invented number", async () => {
    const library = harness();
    const created = await createConversation({ ownerId, documentId, title: null }, library.deps);
    library.hits = [];
    const missing = await submitConversationMessage({ ownerId, conversationId: created.id, question: "Is there a pet allowance?", requestId: "request-1" }, library.deps);
    assert.equal(library.generations, 0);
    assert.equal(missing.assistant.content, DOCUMENT_GAP);
    assert.equal(missing.assistant.insufficientContext, true);
    library.hits = [hit("Daily meals are 45 dollars.")];
    library.answer = "The limit is 999 dollars.";
    const invented = await submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the bonus?", requestId: "request-2" }, library.deps);
    assert.equal(invented.assistant.content, DOCUMENT_GAP);
    assert.equal(invented.assistant.content.includes("999"), false);
    assert.deepEqual(invented.assistant.citations, []);
  });

  it("keeps one pair of messages when a failed request is retried", async () => {
    const library = harness();
    const created = await createConversation({ ownerId, documentId, title: null }, library.deps);
    library.fail = new HttpError(429, "Answer generation is being rate limited. Try again shortly.", [], {
      status: 429,
      code: "RESOURCE_EXHAUSTED",
    });
    await assert.rejects(
      () => submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-1" }, library.deps),
      (error: unknown) => error instanceof HttpError && error.statusCode === 429,
    );
    const failed = library.messages.filter((message) => message.role === "assistant");
    assert.equal(failed.length, 1);
    assert.equal(failed[0]?.status, "failed");
    assert.equal(failed[0]?.failureCategory, "resource_exhausted");
    assert.equal(failed[0]?.content, "");
    library.fail = null;
    const turn = await submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-1" }, library.deps);
    assert.equal(library.messages.filter((message) => message.role === "user").length, 1);
    assert.equal(library.messages.filter((message) => message.role === "assistant").length, 1);
    assert.equal(turn.assistant.status, "completed");
    assert.equal(turn.assistant.content.includes("45"), true);
    assert.equal(library.generations, 2);
    const again = await submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-1" }, library.deps);
    assert.equal(again.assistant.id, turn.assistant.id);
    assert.equal(library.generations, 2);
  });

  it("records provider 503 and 504 failures without saving an answer", async () => {
    for (const [statusCode, code, category] of [
      [502, "UNAVAILABLE", "unavailable"],
      [504, "DEADLINE_EXCEEDED", "timeout"],
    ] as const) {
      const library = harness();
      const created = await createConversation({ ownerId, documentId, title: null }, library.deps);
      library.fail = new HttpError(statusCode, "provider", [], { status: statusCode === 502 ? 503 : 504, code });
      await assert.rejects(
        () => submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-1" }, library.deps),
        (error: unknown) => error instanceof HttpError && error.statusCode === statusCode,
      );
      const assistant = library.messages.find((message) => message.role === "assistant");
      assert.equal(assistant?.status, "failed");
      assert.equal(assistant?.content, "");
      assert.equal(assistant?.failureCategory, category);
      assert.notEqual(assistant?.content, DOCUMENT_GAP);
    }
  });

  it("rejects a second question while one is pending and allows a stale pending request to be replaced", async () => {
    const library = harness();
    const created = await createConversation({ ownerId, documentId, title: null }, library.deps);
    library.messages.push(message(created, "assistant", "pending", "request-old", now.toISOString()));
    await assert.rejects(
      () => submitConversationMessage({ ownerId, conversationId: created.id, question: "What is lodging?", requestId: "request-new" }, library.deps),
      (error: unknown) => error instanceof HttpError && error.statusCode === 409,
    );
    assert.equal(library.generations, 0);
    library.messages[0]!.updatedAt = new Date(now.getTime() - 120_000).toISOString();
    const turn = await submitConversationMessage({ ownerId, conversationId: created.id, question: "What is lodging?", requestId: "request-new" }, library.deps);
    assert.equal(turn.assistant.status, "completed");
    const interrupted = library.messages.find((item) => item.requestId === "request-old");
    assert.equal(interrupted?.status, "failed");
    assert.equal(interrupted?.failureCategory, "interrupted");
    assert.equal(interrupted?.content, "");
    assert.deepEqual(interrupted?.citations, []);
  });

  it("does not complete an answer after the conversation is deleted", async () => {
    const library = harness();
    const created = await createConversation({ ownerId, documentId, title: null }, library.deps);
    library.deleteDuringGenerate = true;
    await assert.rejects(
      () => submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-1" }, library.deps),
      (error: unknown) => error instanceof HttpError && error.statusCode === 404,
    );
    assert.equal(library.messages.some((message) => message.status === "completed" && message.role === "assistant"), false);
  });

  it("turns a duplicate pending message into a conflict and does not generate", async () => {
    const library = harness();
    const created = await createConversation({ ownerId, documentId, title: null }, library.deps);
    const store = library.deps.conversations;
    const insert = store.insertMessage.bind(store);
    store.insertMessage = async (input) => {
      if (input.role === "assistant") {
        const error = new Error("duplicate") as Error & { code: number };
        error.code = 11000;
        throw error;
      }
      return insert(input);
    };
    await assert.rejects(
      () => submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-1" }, library.deps),
      (error: unknown) => error instanceof HttpError && error.statusCode === 409,
    );
    assert.equal(library.generations, 0);
    assert.equal(library.messages.some((message) => message.role === "assistant" && message.status === "completed"), false);
  });

  it("retries an interrupted request in place and keeps one message pair", async () => {
    const library = harness();
    const created = await createConversation({ ownerId, documentId, title: null }, library.deps);
    library.fail = new HttpError(504, "The answer timed out. Try again.", [], { status: 504, code: "DEADLINE_EXCEEDED" });
    await assert.rejects(
      () => submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-1" }, library.deps),
    );
    const assistant = library.messages.find((message) => message.role === "assistant");
    assert.ok(assistant);
    assistant.status = "failed";
    assistant.failureCategory = "interrupted";
    assistant.content = "";
    assistant.citations = [];
    assistant.updatedAt = new Date(now.getTime() - 120_000).toISOString();
    library.fail = null;
    const turn = await submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-1" }, library.deps);
    assert.equal(turn.assistant.status, "completed");
    assert.equal(turn.assistant.id, assistant.id);
    assert.equal(library.messages.filter((message) => message.role === "user").length, 1);
    assert.equal(library.messages.filter((message) => message.role === "assistant").length, 1);
    assert.equal(library.messages.find((message) => message.role === "assistant")?.failureCategory, null);
  });

  it("does not complete an answer after stale recovery takes the pending claim", async () => {
    const library = harness();
    const created = await createConversation({ ownerId, documentId, title: null }, library.deps);
    library.interruptDuringGenerate = true;
    await assert.rejects(
      () => submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-1" }, library.deps),
      (error: unknown) => error instanceof HttpError && error.statusCode === 409,
    );
    const assistant = library.messages.find((message) => message.role === "assistant");
    assert.equal(assistant?.status, "failed");
    assert.equal(assistant?.failureCategory, "interrupted");
    assert.equal(assistant?.content, "");
    assert.deepEqual(assistant?.citations, []);
    library.interruptDuringGenerate = false;
    const turn = await submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-1" }, library.deps);
    assert.equal(turn.assistant.status, "completed");
    assert.equal(library.messages.filter((message) => message.role === "assistant" && message.status === "completed").length, 1);
  });

  it("rejects a second request while another request is generating", async () => {
    const library = harness();
    const created = await createConversation({ ownerId, documentId, title: null }, library.deps);
    let release = () => {};
    library.blockGenerate = new Promise((resolve) => { release = resolve; });
    const first = submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-11" }, library.deps);
    await waitFor(() => library.generations === 1);
    await assert.rejects(
      () => submitConversationMessage({ ownerId, conversationId: created.id, question: "What is lodging?", requestId: "request-22" }, library.deps),
      (error: unknown) => error instanceof HttpError && error.statusCode === 409,
    );
    release();
    const turn = await first;
    assert.equal(turn.assistant.status, "completed");
    assert.equal(library.messages.filter((message) => message.role === "user").length, 1);
    assert.equal(library.messages.filter((message) => message.role === "assistant").length, 1);
    assert.equal(library.generations, 1);
  });

  it("lets one of two retries claim a failed request", async () => {
    const library = harness();
    const created = await createConversation({ ownerId, documentId, title: null }, library.deps);
    library.fail = new HttpError(429, "Answer generation is being rate limited. Try again shortly.", [], { status: 429, code: "RESOURCE_EXHAUSTED" });
    await assert.rejects(
      () => submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-1" }, library.deps),
    );
    library.fail = null;
    const store = library.deps.conversations;
    const update = store.updateMessage.bind(store);
    let claims = 0;
    store.updateMessage = async (id, conversationId, patch, match) => {
      if (patch.status === "pending" && match?.status === "failed") {
        claims += 1;
        if (claims === 1) await new Promise((resolve) => setTimeout(resolve, 30));
      }
      return update(id, conversationId, patch, match);
    };
    const results = await Promise.allSettled([
      submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-1" }, library.deps),
      submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-1" }, library.deps),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    const rejected = results.find((result) => result.status === "rejected");
    assert.equal(rejected?.status, "rejected");
    if (rejected?.status === "rejected") assert.equal(rejected.reason instanceof HttpError && rejected.reason.statusCode === 409, true);
    assert.equal(library.messages.filter((message) => message.role === "user").length, 1);
    assert.equal(library.messages.filter((message) => message.role === "assistant").length, 1);
    assert.equal(library.messages.find((message) => message.role === "assistant")?.status, "completed");
    assert.equal(library.generations, 2);
  });

  it("rejects a reused request id when the question text changes", async () => {
    const library = harness();
    const created = await createConversation({ ownerId, documentId, title: null }, library.deps);
    await submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-1" }, library.deps);
    await assert.rejects(
      () => submitConversationMessage({ ownerId, conversationId: created.id, question: "What is lodging?", requestId: "request-1" }, library.deps),
      (error: unknown) => error instanceof HttpError && error.statusCode === 409,
    );
    assert.equal(library.generations, 1);
    assert.equal(library.messages.filter((message) => message.role === "user").length, 1);
  });

  it("stores the retrieved page and excerpt and drops citations from another document", async () => {
    const library = harness();
    const created = await createConversation({ ownerId, documentId, title: null }, library.deps);
    library.hits = [{ ...hit("Daily meals are limited to 45 dollars."), pageNumber: 4 }];
    const supported = await submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit?", requestId: "request-1" }, library.deps);
    assert.equal(supported.assistant.citations[0]?.pageNumber, 4);
    assert.equal(supported.assistant.citations[0]?.excerpt.includes("45 dollars"), true);
    assert.equal(supported.assistant.citations[0]?.chunkId, chunkId);
    library.hits = [];
    const missing = await submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the bonus?", requestId: "request-2" }, library.deps);
    assert.equal(missing.assistant.content, DOCUMENT_GAP);
    assert.deepEqual(missing.assistant.citations, []);
    assert.equal(supported.assistant.citations.length, 1);
    library.hits = [hit("Daily meals are limited to 45 dollars.")];
    library.citationIds = ["f".repeat(24)];
    const foreign = await submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the meal limit again?", requestId: "request-3" }, library.deps);
    assert.equal(foreign.assistant.content, DOCUMENT_GAP);
    assert.deepEqual(foreign.assistant.citations, []);
    library.citationIds = [chunkId];
    library.hits = [{ ...hit("Daily meals are limited to 45 dollars."), id: "f".repeat(24), documentId: "f".repeat(24) }];
    const otherDocument = await submitConversationMessage({ ownerId, conversationId: created.id, question: "What is the other policy?", requestId: "request-4" }, library.deps);
    assert.equal(otherDocument.assistant.content, DOCUMENT_GAP);
    assert.deepEqual(otherDocument.assistant.citations, []);
    assert.equal(library.generations, 2);
  });

  it("keeps a partial answer and rejects a calculated amount that is not written down", async () => {
    const library = harness();
    const created = await createConversation({ ownerId, documentId, title: null }, library.deps);
    library.insufficient = true;
    library.answer = "Meals are 45 dollars. Lodging is not listed in these sections.";
    const partial = await submitConversationMessage({ ownerId, conversationId: created.id, question: "What are the meal and lodging limits?", requestId: "request-1" }, library.deps);
    assert.equal(partial.assistant.insufficientContext, true);
    assert.equal(partial.assistant.content.includes("45"), true);
    assert.equal(partial.assistant.citations.length, 1);
    library.insufficient = false;
    library.answer = "Half a day is 22.5 dollars.";
    const calculated = await submitConversationMessage({ ownerId, conversationId: created.id, question: "and for half a day?", requestId: "request-2" }, library.deps);
    assert.equal(calculated.assistant.content, DOCUMENT_GAP);
    assert.equal(calculated.assistant.content.includes("22.5"), false);
    assert.deepEqual(calculated.assistant.citations, []);
  });

  it("does not turn a database error into an insufficient-context answer", async () => {
    const library = harness();
    library.deps.conversations.create = async () => {
      throw new Error("database unavailable");
    };
    await assert.rejects(
      () => createConversation({ ownerId, documentId, title: null }, library.deps),
      (error: unknown) => error instanceof Error && error.message === "database unavailable",
    );
  });
});

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail("condition was not met");
}

function harness() {
  const conversations: ConversationRecord[] = [];
  const messages: MessageRecord[] = [];
  const queries: string[] = [];
  const history: string[] = [];
  const state = {
    conversations,
    messages,
    queries,
    history,
    hits: [hit("Daily meals are limited to 45 dollars.")] as RetrievalHit[],
    answer: "The daily meal limit is 45 dollars.",
    citationIds: [chunkId] as string[],
    insufficient: false,
    generations: 0,
    fail: null as HttpError | null,
    deleteDuringGenerate: false,
    interruptDuringGenerate: false,
    blockGenerate: null as Promise<void> | null,
    deps: null as unknown as ConversationDeps,
  };
  const store = memoryStore(state);
  state.deps = {
    documents: {
      async findOwned(userId, id) {
        return userId === ownerId && id === documentId ? readyDocument() : null;
      },
    },
    conversations: store,
    qa: qa(state),
    historyTurns: 6,
    staleMs: 45_000,
    maxQuestionChars: 2000,
    now: () => now,
  };
  return state;
}

function qa(state: {
  queries: string[];
  history: string[];
  hits: RetrievalHit[];
  answer: string;
  citationIds: string[];
  insufficient: boolean;
  generations: number;
  fail: HttpError | null;
  deleteDuringGenerate: boolean;
  interruptDuringGenerate: boolean;
  blockGenerate: Promise<void> | null;
  conversations: ConversationRecord[];
  messages: MessageRecord[];
}): QaDeps {
  return {
    retrieval: {
      documents: { async findOwned(userId, id) { return userId === ownerId && id === documentId ? readyDocument() : null; } },
      readiness: { async countEmbedded() { return 1; } },
      provider: {
        model: "gemini-embedding-001",
        dimensions: 768,
        assertConfigured() {},
        async embed(_task, texts) {
          state.queries.push(texts[0] ?? "");
          return [Array.from({ length: 768 }, () => 0.1)];
        },
      },
      vectors: { async search() { return state.hits; } },
      maxRetries: 0,
      defaultLimit: 4,
      maxLimit: 8,
      numCandidates: 20,
      indexName: "documentChunks_vector",
      sleep: async () => undefined,
      random: () => 0,
    },
    generator: {
      model: "gemini-3.5-flash",
      assertConfigured() {},
      async generate(request) {
        state.generations += 1;
        state.history.push(request.history?.map((turn) => turn.content).join("\n") ?? "");
        if (state.blockGenerate) await state.blockGenerate;
        if (state.deleteDuringGenerate) {
          state.conversations.splice(0, state.conversations.length);
          state.messages.splice(0, state.messages.length);
        }
        if (state.interruptDuringGenerate) {
          const assistant = state.messages.find((message) => message.role === "assistant" && message.status === "pending");
          if (assistant) {
            assistant.status = "failed";
            assistant.failureCategory = "interrupted";
            assistant.content = "";
            assistant.citations = [];
            assistant.updatedAt = new Date(Date.parse(assistant.updatedAt) + 5).toISOString();
          }
        }
        if (state.fail) throw state.fail;
        return {
          answer: state.answer,
          insufficientContext: state.insufficient,
          citationIds: state.citationIds,
          model: "gemini-3.5-flash",
          usage: null,
        };
      },
    },
    maxChunks: 4,
    minScore: 0.5,
    maxContextChars: 12_000,
    maxQuestionChars: 2000,
    excerptChars: 280,
    numCandidates: 20,
    temperature: 0.2,
    maxOutputTokens: 1024,
  };
}

function memoryStore(state: { conversations: ConversationRecord[]; messages: MessageRecord[] }): ConversationStore {
  let sequence = 0;
  const nextId = () => {
    sequence += 1;
    return sequence.toString(16).padStart(24, "a");
  };
  return {
    async create(input) {
      const record: ConversationRecord = {
        id: nextId(),
        ownerId: input.ownerId,
        documentId: input.documentId,
        title: input.title,
        status: "active",
        lastMessageAt: input.lastMessageAt.toISOString(),
        createdAt: input.lastMessageAt.toISOString(),
        updatedAt: input.lastMessageAt.toISOString(),
      };
      state.conversations.push(record);
      return record;
    },
    async list(ownerIdValue, document, page, limit) {
      const items = state.conversations.filter((item) => item.ownerId === ownerIdValue && item.documentId === document);
      return { items: items.slice((page - 1) * limit, page * limit), total: items.length };
    },
    async findOwned(ownerIdValue, conversationId) {
      return state.conversations.find((item) => item.id === conversationId && item.ownerId === ownerIdValue) ?? null;
    },
    async touch(ownerIdValue, conversationId, lastMessageAt, title) {
      const conversation = state.conversations.find((item) => item.id === conversationId && item.ownerId === ownerIdValue);
      if (!conversation) return null;
      conversation.lastMessageAt = lastMessageAt.toISOString();
      if (title) conversation.title = title;
      return conversation;
    },
    async removeOwned(ownerIdValue, conversationId) {
      const index = state.conversations.findIndex((item) => item.id === conversationId && item.ownerId === ownerIdValue);
      if (index < 0) return false;
      state.conversations.splice(index, 1);
      return true;
    },
    async insertMessage(input) {
      const record = drafted(nextId(), input);
      state.messages.push(record);
      return record;
    },
    async findByRequest(conversationId, requestId) {
      return state.messages.filter((item) => item.conversationId === conversationId && item.requestId === requestId);
    },
    async listMessages(conversationId, page, limit) {
      const all = state.messages.filter((item) => item.conversationId === conversationId).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
      const end = all.length - (page - 1) * limit;
      const start = Math.max(0, end - limit);
      return { items: all.slice(start, end), total: all.length };
    },
    async updateMessage(id, conversationId, patch, match) {
      if (!state.conversations.some((item) => item.id === conversationId)) return null;
      const message = state.messages.find((item) => item.id === id && item.conversationId === conversationId);
      if (!message) return null;
      if (match && message.status !== match.status) return null;
      if (match?.updatedAt && message.updatedAt !== match.updatedAt) return null;
      Object.assign(message, patch, { updatedAt: new Date(Date.parse(message.updatedAt) + 1).toISOString() });
      return message;
    },
    async findFreshPending(conversationId, staleBefore) {
      return state.messages.find((item) => item.conversationId === conversationId && item.role === "assistant" && item.status === "pending" && item.updatedAt >= staleBefore.toISOString()) ?? null;
    },
    async failStalePending(conversationId, staleBefore) {
      for (const message of state.messages) {
        if (message.conversationId === conversationId && message.role === "assistant" && message.status === "pending" && message.updatedAt < staleBefore.toISOString()) {
          message.status = "failed";
          message.failureCategory = "interrupted";
          message.content = "";
          message.citations = [];
          message.updatedAt = new Date(staleBefore.getTime() - 1).toISOString();
        }
      }
    },
    async deleteMessages(conversationId) {
      for (let index = state.messages.length - 1; index >= 0; index -= 1) {
        if (state.messages[index]?.conversationId === conversationId) state.messages.splice(index, 1);
      }
    },
  };
}

function drafted(id: string, input: MessageDraft & { createdAt: Date }): MessageRecord {
  return {
    id,
    conversationId: input.conversationId,
    ownerId: input.ownerId,
    documentId: input.documentId,
    role: input.role,
    content: input.content,
    citations: input.citations,
    requestId: input.requestId,
    status: input.status,
    insufficientContext: input.insufficientContext,
    clarification: input.clarification,
    failureCategory: input.failureCategory,
    createdAt: input.createdAt.toISOString(),
    updatedAt: input.createdAt.toISOString(),
  };
}

function message(conversation: ConversationRecord, role: "user" | "assistant", status: MessageRecord["status"], requestId: string, updatedAt: string): MessageRecord {
  return {
    id: `seed-${requestId}`,
    conversationId: conversation.id,
    ownerId: conversation.ownerId,
    documentId: conversation.documentId,
    role,
    content: "",
    citations: [],
    requestId,
    status,
    insufficientContext: false,
    clarification: false,
    failureCategory: null,
    createdAt: updatedAt,
    updatedAt,
  };
}

function hit(text: string): RetrievalHit {
  return { id: chunkId, documentId, pageNumber: 2, chunkIndex: 1, text, tokenCount: 8, score: 0.91 };
}

function readyDocument(): StoredDocument {
  return {
    id: documentId,
    ownerId,
    originalName: "policy.pdf",
    storedName: "policy.pdf",
    mimeType: "application/pdf",
    size: 10,
    storageKey: "d".repeat(24),
    storageProvider: "gridfs",
    status: "ready",
    pageCount: 2,
    processing: null,
    chunking: {
      status: "ready",
      chunkCount: 1,
      totalTokens: 8,
      pagesChunked: 1,
      pagesSkipped: 0,
      chunkingVersion: "1",
      encoding: "cl100k_base",
      targetTokens: 800,
      overlapTokens: 120,
      message: null,
    },
    embedding: {
      status: "ready",
      totalChunks: 1,
      embeddedChunks: 1,
      failedChunks: 0,
      pendingChunks: 0,
      model: "gemini-embedding-001",
      dimensions: 768,
      embeddingVersion: "1",
      embeddedAt: null,
      message: null,
    },
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
}
