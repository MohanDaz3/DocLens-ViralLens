export type ConversationRecord = {
  id: string;
  ownerId: string;
  documentId: string;
  title: string;
  status: "active" | "archived";
  lastMessageAt: string;
  createdAt: string;
  updatedAt: string;
};

export type StoredCitation = {
  chunkId: string;
  pageNumber: number;
  chunkIndex: number;
  excerpt: string;
};

export type MessageRecord = {
  id: string;
  conversationId: string;
  ownerId: string;
  documentId: string;
  role: "user" | "assistant";
  content: string;
  citations: StoredCitation[];
  requestId: string;
  status: "pending" | "completed" | "failed";
  insufficientContext: boolean;
  clarification: boolean;
  failureCategory: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MessageDraft = Omit<MessageRecord, "id" | "createdAt" | "updatedAt">;

export interface ConversationStore {
  create(input: { ownerId: string; documentId: string; title: string; lastMessageAt: Date }): Promise<ConversationRecord>;
  list(ownerId: string, documentId: string, page: number, limit: number): Promise<{ items: ConversationRecord[]; total: number }>;
  findOwned(ownerId: string, conversationId: string): Promise<ConversationRecord | null>;
  touch(ownerId: string, conversationId: string, lastMessageAt: Date, title?: string): Promise<ConversationRecord | null>;
  removeOwned(ownerId: string, conversationId: string): Promise<boolean>;
  insertMessage(input: MessageDraft & { createdAt: Date }): Promise<MessageRecord>;
  findByRequest(conversationId: string, requestId: string): Promise<MessageRecord[]>;
  listMessages(conversationId: string, page: number, limit: number): Promise<{ items: MessageRecord[]; total: number }>;
  updateMessage(
    id: string,
    conversationId: string,
    patch: Partial<Pick<MessageRecord, "content" | "citations" | "status" | "insufficientContext" | "clarification" | "failureCategory">>,
    match?: { status: MessageRecord["status"]; updatedAt?: string },
  ): Promise<MessageRecord | null>;
  findFreshPending(conversationId: string, staleBefore: Date): Promise<MessageRecord | null>;
  failStalePending(conversationId: string, staleBefore: Date): Promise<void>;
  deleteMessages(conversationId: string): Promise<void>;
}
