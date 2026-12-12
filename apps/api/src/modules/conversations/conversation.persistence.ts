import mongoose from "mongoose";
import { ConversationModel } from "../../models/conversation.model";
import { ConversationMessageModel } from "../../models/conversation-message.model";
import type { ConversationRecord, ConversationStore, MessageRecord, StoredCitation } from "./conversation.types";

function iso(value: Date | undefined): string {
  return (value ?? new Date(0)).toISOString();
}

function toConversation(record: {
  _id: { toString(): string };
  owner: { toString(): string };
  documentId: { toString(): string };
  title: string;
  status: "active" | "archived";
  lastMessageAt: Date;
  createdAt?: Date;
  updatedAt?: Date;
}): ConversationRecord {
  return {
    id: record._id.toString(),
    ownerId: record.owner.toString(),
    documentId: record.documentId.toString(),
    title: record.title,
    status: record.status,
    lastMessageAt: iso(record.lastMessageAt),
    createdAt: iso(record.createdAt),
    updatedAt: iso(record.updatedAt),
  };
}

function toMessage(record: {
  _id: { toString(): string };
  conversationId: { toString(): string };
  owner: { toString(): string };
  documentId: { toString(): string };
  role: "user" | "assistant";
  content: string;
  citations: StoredCitation[];
  requestId: string;
  status: "pending" | "completed" | "failed";
  insufficientContext: boolean;
  clarification: boolean;
  failureCategory?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}): MessageRecord {
  return {
    id: record._id.toString(),
    conversationId: record.conversationId.toString(),
    ownerId: record.owner.toString(),
    documentId: record.documentId.toString(),
    role: record.role,
    content: record.content,
    citations: record.citations.map((citation) => ({
      chunkId: citation.chunkId,
      pageNumber: citation.pageNumber,
      chunkIndex: citation.chunkIndex,
      excerpt: citation.excerpt,
    })),
    requestId: record.requestId,
    status: record.status,
    insufficientContext: record.insufficientContext,
    clarification: record.clarification,
    failureCategory: record.failureCategory ?? null,
    createdAt: iso(record.createdAt),
    updatedAt: iso(record.updatedAt),
  };
}

export const mongooseConversationStore: ConversationStore = {
  async create(input) {
    const conversation = await ConversationModel.create({
      owner: input.ownerId,
      documentId: input.documentId,
      title: input.title,
      status: "active",
      lastMessageAt: input.lastMessageAt,
    });
    return toConversation(conversation);
  },

  async list(ownerId, documentId, page, limit) {
    const filter = { owner: ownerId, documentId };
    const [items, total] = await Promise.all([
      ConversationModel.find(filter).sort({ lastMessageAt: -1 }).skip((page - 1) * limit).limit(limit),
      ConversationModel.countDocuments(filter),
    ]);
    return { items: items.map((item) => toConversation(item)), total };
  },

  async findOwned(ownerId, conversationId) {
    if (!mongoose.isValidObjectId(conversationId)) return null;
    const conversation = await ConversationModel.findOne({ _id: conversationId, owner: ownerId });
    return conversation ? toConversation(conversation) : null;
  },

  async touch(ownerId, conversationId, lastMessageAt, title) {
    if (!mongoose.isValidObjectId(conversationId)) return null;
    const conversation = await ConversationModel.findOneAndUpdate(
      { _id: conversationId, owner: ownerId },
      { $set: { lastMessageAt, ...(title ? { title } : {}) } },
      { returnDocument: "after" },
    );
    return conversation ? toConversation(conversation) : null;
  },

  async removeOwned(ownerId, conversationId) {
    if (!mongoose.isValidObjectId(conversationId)) return false;
    const conversation = await ConversationModel.findOneAndDelete({ _id: conversationId, owner: ownerId });
    return Boolean(conversation);
  },

  async insertMessage(input) {
    const message = await ConversationMessageModel.create({
      conversationId: input.conversationId,
      owner: input.ownerId,
      documentId: input.documentId,
      role: input.role,
      content: input.content,
      citations: input.citations,
      requestId: input.requestId,
      status: input.status,
      insufficientContext: input.insufficientContext,
      clarification: input.clarification,
      failureCategory: input.failureCategory,
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
    });
    return toMessage(message);
  },

  async findByRequest(conversationId, requestId) {
    const messages = await ConversationMessageModel.find({ conversationId, requestId }).sort({ createdAt: 1 });
    return messages.map((message) => toMessage(message));
  },

  async listMessages(conversationId, page, limit) {
    const filter = { conversationId };
    const total = await ConversationMessageModel.countDocuments(filter);
    const items = await ConversationMessageModel.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit);
    return { items: items.reverse().map((message) => toMessage(message)), total };
  },

  async updateMessage(id, conversationId, patch, match) {
    if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(conversationId)) return null;
    const filter: { _id: string; conversationId: string; status?: MessageRecord["status"]; updatedAt?: Date } = {
      _id: id,
      conversationId,
    };
    if (match?.status) filter.status = match.status;
    if (match?.updatedAt) filter.updatedAt = new Date(match.updatedAt);
    const message = await ConversationMessageModel.findOneAndUpdate(
      filter,
      { $set: patch },
      { returnDocument: "after" },
    );
    return message ? toMessage(message) : null;
  },

  async findFreshPending(conversationId, staleBefore) {
    const message = await ConversationMessageModel.findOne({
      conversationId,
      role: "assistant",
      status: "pending",
      updatedAt: { $gte: staleBefore },
    }).sort({ createdAt: 1 });
    return message ? toMessage(message) : null;
  },

  async failStalePending(conversationId, staleBefore) {
    await ConversationMessageModel.updateMany(
      { conversationId, role: "assistant", status: "pending", updatedAt: { $lt: staleBefore } },
      { $set: { status: "failed", failureCategory: "interrupted", content: "", citations: [] } },
    );
  },

  async deleteMessages(conversationId) {
    await ConversationMessageModel.deleteMany({ conversationId });
  },
};
