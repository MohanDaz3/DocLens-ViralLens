export type ConversationSummary = {
  id: string;
  title: string;
  lastMessageAt: string;
};

export type ConversationCitation = {
  chunkId: string;
  pageNumber: number;
  excerpt: string;
};

export type ConversationMessage = {
  id: string;
  requestId: string;
  role: "user" | "assistant";
  content: string;
  citations: ConversationCitation[];
  status: "pending" | "completed" | "failed";
  failureCategory: string | null;
  insufficientContext: boolean;
  clarification: boolean;
};

export type ConversationSession = {
  documentId: string;
  conversations: ConversationSummary[];
  activeId: string | null;
  messages: ConversationMessage[];
  draft: string;
  sending: boolean;
  loading: boolean;
  error: string | null;
  confirmDelete: boolean;
  requestId: string | null;
  requestQuestion: string | null;
};

export function idleConversation(documentId: string): ConversationSession {
  return {
    documentId,
    conversations: [],
    activeId: null,
    messages: [],
    draft: "",
    sending: false,
    loading: false,
    error: null,
    confirmDelete: false,
    requestId: null,
    requestQuestion: null,
  };
}

export function visibleConversation(session: ConversationSession | null, documentId: string): ConversationSession {
  if (!session || session.documentId !== documentId) return idleConversation(documentId);
  return session;
}

export function showConversations(session: ConversationSession | null, documentId: string, conversations: ConversationSummary[]): ConversationSession {
  const current = visibleConversation(session, documentId);
  return { ...current, conversations, loading: false, error: null };
}

export function openConversation(session: ConversationSession, documentId: string, activeId: string, messages: ConversationMessage[]): ConversationSession {
  if (session.documentId !== documentId) return session;
  return { ...session, activeId, messages, loading: false, error: null, confirmDelete: false, draft: "", requestId: null, requestQuestion: null };
}

export function updateConversationDraft(session: ConversationSession | null, documentId: string, draft: string): ConversationSession {
  const current = visibleConversation(session, documentId);
  return { ...current, draft, error: null };
}

export function beginConversationSend(
  session: ConversationSession | null,
  documentId: string,
  requestId: string,
): { ok: true; question: string; requestId: string; session: ConversationSession } | { ok: false; session: ConversationSession } {
  const current = visibleConversation(session, documentId);
  if (current.sending || !current.activeId) return { ok: false, session: current };
  const question = current.draft.trim();
  if (!question) return { ok: false, session: { ...current, error: "Enter a question about this document." } };
  if (question.length > 2000) return { ok: false, session: { ...current, error: "That question is too long." } };
  const id = nextRequestId(current, requestId);
  return {
    ok: true,
    question,
    requestId: id,
    session: { ...current, draft: "", sending: true, error: null, requestId: id, requestQuestion: question, confirmDelete: false },
  };
}

export function nextRequestId(session: ConversationSession, fallback: string): string {
  const question = session.draft.trim();
  if (session.requestId && session.requestQuestion === question) return session.requestId;
  const failed = [...session.messages].reverse().find((message) => message.role === "assistant" && message.status === "failed");
  if (!failed) return fallback;
  const user = session.messages.find((message) => message.role === "user" && message.requestId === failed.requestId);
  if (user && user.content.trim() === question) return failed.requestId;
  return fallback;
}

export function conversationMessageBody(message: ConversationMessage): { text: string; alert: boolean; showCitations: boolean } {
  if (message.status === "pending") return { text: "Answering this question…", alert: false, showCitations: false };
  if (message.status === "failed") {
    const text = message.failureCategory === "interrupted"
      ? "This question was interrupted. Ask it again to retry."
      : "This question did not receive an answer. Ask it again to retry.";
    return { text, alert: true, showCitations: false };
  }
  return { text: message.content, alert: false, showCitations: message.citations.length > 0 };
}

export function completeConversationSend(
  session: ConversationSession,
  documentId: string,
  messages: ConversationMessage[],
  conversations: ConversationSummary[],
): ConversationSession {
  if (session.documentId !== documentId || !session.sending) return session;
  return { ...session, sending: false, error: null, requestId: null, requestQuestion: null, messages, conversations };
}

export function failConversationSend(session: ConversationSession, documentId: string, message: string): ConversationSession {
  if (session.documentId !== documentId || !session.sending) return session;
  return { ...session, sending: false, error: message };
}

export function recordFailedSend(session: ConversationSession, documentId: string): ConversationSession {
  if (session.documentId !== documentId || !session.requestId || !session.requestQuestion) return session;
  if (session.messages.some((message) => message.requestId === session.requestId && message.role === "assistant")) return session;
  const requestId = session.requestId;
  const user: ConversationMessage = {
    id: `local-${requestId}-user`,
    requestId,
    role: "user",
    content: session.requestQuestion,
    citations: [],
    status: "completed",
    failureCategory: null,
    insufficientContext: false,
    clarification: false,
  };
  const assistant: ConversationMessage = {
    id: `local-${requestId}-assistant`,
    requestId,
    role: "assistant",
    content: "",
    citations: [],
    status: "failed",
    failureCategory: null,
    insufficientContext: false,
    clarification: false,
  };
  return { ...session, messages: [...session.messages, user, assistant] };
}

export function requestConversationDelete(session: ConversationSession, documentId: string): ConversationSession {
  if (session.documentId !== documentId || !session.activeId) return session;
  return { ...session, confirmDelete: true, error: null };
}

export function cancelConversationDelete(session: ConversationSession, documentId: string): ConversationSession {
  if (session.documentId !== documentId) return session;
  return { ...session, confirmDelete: false };
}
