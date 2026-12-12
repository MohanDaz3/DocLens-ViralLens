import assert from "node:assert/strict";
import { describe, it } from "node:test";
import mongoose from "mongoose";
import { ConversationModel } from "../src/models/conversation.model";
import { ConversationMessageModel } from "../src/models/conversation-message.model";

describe("Conversation models", () => {
  it("requires an owner and a document", async () => {
    const conversation = new ConversationModel({});
    const error = await conversation.validate().then(
      () => undefined,
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof mongoose.Error.ValidationError);
    assert.ok(error.errors.owner);
    assert.ok(error.errors.documentId);
    assert.ok(error.errors.title);
  });

  it("indexes conversations by owner and messages by request", () => {
    const conversations = ConversationModel.schema.indexes().map(([fields]) => fields);
    assert.ok(conversations.some((fields) => fields.owner === 1 && fields.documentId === 1 && fields.lastMessageAt === -1));
    assert.ok(conversations.some((fields) => fields.owner === 1 && fields.lastMessageAt === -1));
    const messages = ConversationMessageModel.schema.indexes();
    assert.ok(messages.some(([fields]) => fields.conversationId === 1 && fields.createdAt === 1));
    assert.ok(messages.some(([fields, options]) => fields.conversationId === 1 && fields.requestId === 1 && fields.role === 1 && options.unique === true));
    assert.ok(messages.some(([, options]) => options.unique === true && options.partialFilterExpression?.status === "pending"));
  });

  it("rejects an oversized message and an unknown role", async () => {
    const message = new ConversationMessageModel({
      conversationId: new mongoose.Types.ObjectId(),
      owner: new mongoose.Types.ObjectId(),
      documentId: new mongoose.Types.ObjectId(),
      role: "system",
      content: "x".repeat(8001),
      requestId: "request-1",
      status: "completed",
    });
    const error = await message.validate().then(
      () => undefined,
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof mongoose.Error.ValidationError);
    assert.ok(error.errors.role);
    assert.ok(error.errors.content);
  });

  it("keeps interrupted on the failure category and rejects it as a status", async () => {
    const message = new ConversationMessageModel({
      conversationId: new mongoose.Types.ObjectId(),
      owner: new mongoose.Types.ObjectId(),
      documentId: new mongoose.Types.ObjectId(),
      role: "assistant",
      content: "",
      requestId: "request-1",
      status: "interrupted",
      failureCategory: "interrupted",
    });
    const error = await message.validate().then(
      () => undefined,
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof mongoose.Error.ValidationError);
    assert.ok(error.errors.status);
    assert.equal(error.errors.failureCategory, undefined);
    const failed = new ConversationMessageModel({
      conversationId: new mongoose.Types.ObjectId(),
      owner: new mongoose.Types.ObjectId(),
      documentId: new mongoose.Types.ObjectId(),
      role: "assistant",
      content: "",
      requestId: "request-1",
      status: "failed",
      failureCategory: "interrupted",
    });
    await failed.validate();
  });
});
