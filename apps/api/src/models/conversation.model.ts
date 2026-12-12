import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";

const conversationStatuses = ["active", "archived"] as const;

const conversationSchema = new Schema(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    documentId: { type: Schema.Types.ObjectId, ref: "Document", required: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    status: { type: String, enum: conversationStatuses, required: true, default: "active" },
    lastMessageAt: { type: Date, required: true },
  },
  { timestamps: true },
);

conversationSchema.index({ owner: 1, documentId: 1, lastMessageAt: -1 });
conversationSchema.index({ owner: 1, lastMessageAt: -1 });

export type ConversationStatus = (typeof conversationStatuses)[number];
export type Conversation = InferSchemaType<typeof conversationSchema>;

export const ConversationModel: Model<Conversation> =
  (mongoose.models.Conversation as Model<Conversation> | undefined) ??
  mongoose.model<Conversation>("Conversation", conversationSchema);
