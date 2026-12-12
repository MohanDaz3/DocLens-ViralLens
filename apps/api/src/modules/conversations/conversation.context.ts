export const DOCUMENT_GAP = "I couldn't find sufficient information about this in the uploaded document.";
export const CLARIFICATION = "Which part of the document should I look at?";

const FOLLOW_UP = /\b(this|that|it|they|those|previous|earlier|too)\b|^(and|what about|how about|does this|does that)\b/i;
const AMBIGUOUS = /^(and|why|how|what about (that|this)|does this apply|and for that)\??$/i;

export function standaloneRetrievalQuery(question: string, priorUserQuestions: string[]): { query: string; ambiguous: boolean } {
  const trimmed = question.trim();
  const followUp = FOLLOW_UP.test(trimmed);
  if (!followUp || priorUserQuestions.length === 0) return { query: trimmed, ambiguous: false };
  if (AMBIGUOUS.test(trimmed)) return { query: trimmed, ambiguous: true };
  const recent = priorUserQuestions.slice(-2).join("\n");
  return { query: `${recent}\nFollow-up: ${trimmed}`, ambiguous: false };
}

export function numbersSupported(answer: string, evidence: string): boolean {
  const numbers = answer.match(/\d+(?:\.\d+)?/g) ?? [];
  return numbers.every((value) => evidence.includes(value));
}
