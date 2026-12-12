import { GenerationError, type GenerationProvider } from "../../services/generation/generation-provider";
import type { DocumentOverview } from "./documents.types";

export const OVERVIEW_VERSION = "overview-v1";
export const OVERVIEW_CONTEXT_CHARS = 4000;
export const OVERVIEW_OUTPUT_TOKENS = 180;

const STOPWORDS = new Set([
  "about", "after", "again", "also", "and", "are", "because", "been", "before", "being",
  "between", "both", "but", "can", "could", "does", "each", "for", "from", "have", "into",
  "its", "may", "must", "not", "only", "other", "over", "per", "shall", "should", "than",
  "that", "the", "their", "them", "then", "there", "these", "this", "those", "through",
  "under", "was", "were", "what", "when", "where", "which", "while", "with", "within",
  "without", "would", "your",
]);

export function boundOverviewText(pages: { text: string }[]): string {
  return pages.map((page) => page.text.replace(/\s+/g, " ").trim()).filter((text) => text.length > 0).join("\n").slice(0, OVERVIEW_CONTEXT_CHARS);
}

export function extractKeywords(text: string, limit = 6): string[] {
  const counts = new Map<string, number>();
  for (const match of text.toLowerCase().matchAll(/[a-z][a-z0-9-]{3,}/g)) {
    const word = match[0];
    if (!word || STOPWORDS.has(word)) continue;
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, limit)
    .map(([word]) => word.charAt(0).toUpperCase() + word.slice(1));
}

export async function summarizeDocumentText(text: string, documentId: string, generator: GenerationProvider): Promise<string> {
  const generated = await generator.generate({
    systemInstruction: "Summarize only the supplied document text in two or three sentences. Do not add facts, numbers, or rules that are not in the text.",
    question: "Write a short overview of this document.",
    sources: [{
      chunkId: "overview",
      documentId,
      pageNumber: 1,
      chunkIndex: 0,
      text,
    }],
    temperature: 0.2,
    maxOutputTokens: OVERVIEW_OUTPUT_TOKENS,
  });
  const summary = generated.answer.trim();
  if (!summary || generated.insufficientContext) {
    throw new GenerationError("empty");
  }
  return summary.slice(0, 1200);
}

export function failedOverview(keywords: string[], category: string): DocumentOverview {
  return {
    status: "failed",
    summary: null,
    keywords,
    version: OVERVIEW_VERSION,
    message: "The document overview could not be created.",
    errorCategory: category,
  };
}

export function readyOverview(summary: string, keywords: string[]): DocumentOverview {
  return {
    status: "ready",
    summary,
    keywords,
    version: OVERVIEW_VERSION,
    message: null,
    errorCategory: null,
  };
}
