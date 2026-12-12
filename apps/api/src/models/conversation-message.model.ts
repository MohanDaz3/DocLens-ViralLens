import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";

const messageRoles = ["user", "assistant"] as const;
const messageStatuses = ["pending", "completed", "failed"] as const;

const citationSchema = new Schema(
  {
    chunkId: { type: String, required: true, maxlength: 64 },
    pageNumber: { type: Number, required: true, min: 1 },
    chunkIndex: { type: Number, required: true, min: 0 },
    excerpt: { type: String, required: true, maxlength: 1000 },
  },
  { _id: false },
);

const conversationMessageSchema = new Schema(
  {
    conversationId: { type: Schema.Types.ObjectId, ref: "Conversation", required: true },
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    documentId: { type: Schema.Types.ObjectId, ref: "Document", required: true },
    role: { type: String, enum: messageRoles, required: true },
    content: { type: String, maxlength: 8000, default: "" },
    citations: { type: [citationSchema], required: true, default: [] },
    requestId: { type: String, required: true, maxlength: 80 },
    status: { type: String, enum: messageStatuses, required: true },
    insufficientContext: { type: Boolean, required: true, default: false },
    clarification: { type: Boolean, required: true, default: false },
    failureCategory: { type: String, required: false, default: null, maxlength: 64 },
  },
  { timestamps: true },
);

conversationMessageSchema.index({ conversationId: 1, createdAt: 1 });
conversationMessageSchema.index({ owner: 1, documentId: 1, createdAt: -1 });
conversationMessageSchema.index({ conversationId: 1, requestId: 1, role: 1 }, { unique: true });
conversationMessageSchema.index(
  { conversationId: 1 },
  { unique: true, partialFilterExpression: { role: "assistant", status: "pending" } },
);

export type MessageRole = (typeof messageRoles)[number];
export type MessageStatus = (typeof messageStatuses)[number];
export type ConversationMessage = InferSchemaType<typeof conversationMessageSchema>;

export const ConversationMessageModel: Model<ConversationMessage> =
  (mongoose.models.ConversationMessage as Model<ConversationMessage> | undefined) ??
  mongoose.model<ConversationMessage>("ConversationMessage", conversationMessageSchema);
