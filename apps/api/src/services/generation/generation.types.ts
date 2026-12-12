export type GenerationUsage = {
  promptTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
};

export type GenerationSource = {
  chunkId: string;
  documentId: string;
  pageNumber: number;
  chunkIndex: number;
  text: string;
};

export type GenerationRequest = {
  systemInstruction: string;
  question: string;
  sources: GenerationSource[];
  temperature: number;
  maxOutputTokens: number;
  history?: { role: "user" | "assistant"; content: string }[];
};

export type GeneratedAnswer = {
  answer: string;
  insufficientContext: boolean;
  citationIds: string[];
  model: string;
  usage: GenerationUsage | null;
};

export type GenerationErrorCategory =
  | "missing_key"
  | "auth"
  | "rate_limit"
  | "resource_exhausted"
  | "unavailable"
  | "timeout"
  | "safety"
  | "malformed"
  | "empty"
  | "transient";

export const INSUFFICIENT_ANSWER = "The document does not provide enough information to answer that.";
