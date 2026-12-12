import { performance } from "node:perf_hooks";
import type {
  EvidenceAssessment,
  EvidenceChunk,
  EvidenceChunkRef,
  EvidenceConflict,
  EvidenceDecision,
  EvidenceInput,
  RejectedChunk,
} from "./evidence.types";
import { parseEvidenceAssessment } from "./evidence.validation";

const STOPWORDS = new Set([
  "a", "an", "the", "of", "to", "for", "and", "or", "in", "on", "with", "from", "by",
  "is", "are", "was", "were", "be", "been", "being", "do", "does", "did", "what", "which",
  "who", "whom", "when", "where", "why", "how", "this", "that", "these", "those", "it",
  "its", "they", "them", "their", "about", "into", "than", "then", "as", "at", "if",
  "not", "no", "yes", "can", "may", "must", "should", "would", "could", "will", "just",
  "also", "all", "any", "some", "such", "there", "here", "please", "tell", "me", "i",
  "we", "you", "your", "our", "policy", "document", "say", "says", "said", "state",
  "stated", "employee", "employees", "according", "again", "there",
]);

const GENERIC = new Set([
  "limit", "require", "requir", "cost", "amount", "rate", "date", "time", "total",
  "need", "make", "take", "give", "use", "allow", "cover", "apply", "follow", "include",
]);

const UNIT_WORDS = new Set(["dollar", "cent", "percent", "mile", "usd"]);

const QUANTITY = /\b(how much|how many|limit|rate|cost|price|amount|allowance|fee)\b/i;
const DATE_ASK = /\bwhen\b/i;
const DATE_SUBJECT = /\b(book\w*|deadline|due|date)\b/i;
const DATE_VALUE = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\b\d{4}\b|\b\d{1,2}[/-]\d{1,2}\b/i;
const CONDITION_ASK = /\b(what condition|under what|what exception|what approval|unless)\b|\bapproval\b/i;
const CONDITION_VALUE = /\b(if|unless|approval|except|provided|only if|over|at least)\b/i;
const UNIT_VALUE = /\b(dollars?|cents?|percent|%|miles?|days?|nights?|usd|\$)\b/i;

const CONFLICT_SUMMARY = "Retrieved sections assign different amounts to the same subject.";

export function assessEvidence(input: EvidenceInput): EvidenceAssessment {
  const started = performance.now();
  const rejected: RejectedChunk[] = [];
  const candidates: EvidenceChunk[] = [];
  for (const chunk of input.chunks) {
    const ref = chunkRef(chunk);
    if (chunk.documentId !== input.documentId) {
      rejected.push({ ...ref, rejection: "wrong_document" });
      continue;
    }
    if (chunk.text.trim().length === 0) {
      rejected.push({ ...ref, rejection: "empty_text" });
      continue;
    }
    if (input.strategy === "semantic" && !(Number.isFinite(chunk.score) && chunk.score >= input.semanticMinScore)) {
      rejected.push({ ...ref, rejection: "below_semantic_threshold" });
      continue;
    }
    candidates.push(chunk);
  }

  const parts = questionParts(input.question);
  const partStems = parts.map((part) => specificStems(part));
  const support = partStems.map((stems) => supportingChunks(candidates, stems));
  const covered = support.filter((item) => item.covered);
  const eligible = uniqueChunks(covered.flatMap((item) => item.chunks));
  const eligibleIds = new Set(eligible.map((chunk) => chunk.id));
  for (const chunk of candidates) {
    if (!eligibleIds.has(chunk.id)) rejected.push({ ...chunkRef(chunk), rejection: "unrelated_to_question" });
  }

  const conflicts = findConflicts(eligible);
  let decision: EvidenceDecision = "sufficient";
  let reason = "sufficient_support";
  let clarificationQuestion: string | null = null;
  if (input.chunks.length === 0 || candidates.length === 0) {
    decision = "insufficient";
    reason = input.chunks.length === 0 ? "empty_retrieval" : candidates.length === 0 && input.strategy === "semantic"
      ? "below_semantic_threshold"
      : "no_candidate_chunks";
  } else if (covered.length === 0) {
    decision = "insufficient";
    reason = "unrelated_to_question";
  } else if (covered.length < parts.length) {
    decision = "clarification_required";
    reason = "partial_coverage";
    const missing = parts.filter((_part, index) => !support[index]?.covered);
    clarificationQuestion = clarificationForPart(missing[0] ?? "the remaining part");
  } else if (QUANTITY.test(input.question) && !hasNumber(eligible)) {
    decision = "clarification_required";
    reason = "missing_amount";
    clarificationQuestion = "Which amount should I use?";
  } else if (QUANTITY.test(input.question) && hasNumber(eligible) && !hasUnit(eligible)) {
    decision = "clarification_required";
    reason = "missing_unit";
    clarificationQuestion = "Which unit should I use?";
  } else if (DATE_ASK.test(input.question) && DATE_SUBJECT.test(input.question) && !hasDate(eligible)) {
    decision = "clarification_required";
    reason = "missing_date";
    clarificationQuestion = "Which date should I use?";
  } else if (CONDITION_ASK.test(input.question) && !hasCondition(eligible)) {
    decision = "clarification_required";
    reason = "missing_condition";
    clarificationQuestion = "Which condition should I apply?";
  } else if (conflicts.length > 0) {
    decision = "conflicting";
    reason = "conflicting_amounts";
  }

  const durationMs = Math.max(0, performance.now() - started);
  return parseEvidenceAssessment({
    decision,
    reason,
    clarificationQuestion,
    eligibleChunks: decision === "insufficient" ? [] : eligible.map(chunkRef),
    rejectedChunks: decision === "insufficient"
      ? [...rejected, ...eligible.filter((chunk) => !rejected.some((item) => item.id === chunk.id)).map((chunk) => ({ ...chunkRef(chunk), rejection: "unrelated_to_question" as const }))]
      : rejected,
    evidenceCoverage: { parts: parts.length, coveredParts: covered.length },
    conflicts,
    assessmentMetadata: {
      strategy: input.strategy,
      documentId: input.documentId,
      ownerId: input.ownerId,
      retrievedCount: input.chunks.length,
      eligibleCount: decision === "insufficient" ? 0 : eligible.length,
      rejectedCount: input.chunks.length - (decision === "insufficient" ? 0 : eligible.length),
      durationMs,
      semanticThreshold: input.strategy === "semantic" ? input.semanticMinScore : null,
      generationPermitted: decision === "sufficient",
    },
  });
}

function supportingChunks(chunks: EvidenceChunk[], stems: string[]): { covered: boolean; chunks: EvidenceChunk[] } {
  if (stems.length === 0) return { covered: false, chunks: [] };
  const matched = new Set<string>();
  const holders: EvidenceChunk[] = [];
  for (const chunk of chunks) {
    const present = stems.filter((stem) => chunkStems(chunk.text).has(stem));
    if (present.length === 0) continue;
    for (const stem of present) matched.add(stem);
    holders.push(chunk);
  }
  const covered = matched.size / stems.length >= 0.5;
  if (!covered) return { covered: false, chunks: [] };
  const strong = holders.filter((chunk) => {
    const present = stems.filter((stem) => chunkStems(chunk.text).has(stem)).length;
    return present / stems.length >= 0.5;
  });
  if (strong.length === 0) return { covered: false, chunks: [] };
  return { covered: true, chunks: strong };
}

function findConflicts(chunks: EvidenceChunk[]): EvidenceConflict[] {
  const claims: { id: string; stems: string[]; value: number }[] = [];
  for (const chunk of chunks) {
    for (const sentence of chunk.text.split(/[.!?]+/)) {
      const numbers = sentence.match(/\d+(?:\.\d+)?/g) ?? [];
      const stems = [...specificStems(sentence)].filter((stem) => !UNIT_WORDS.has(stem));
      for (const raw of numbers) {
        claims.push({ id: chunk.id, stems, value: Number(raw) });
      }
    }
  }
  const conflicts: EvidenceConflict[] = [];
  const seen = new Set<string>();
  for (let left = 0; left < claims.length; left += 1) {
    for (let right = left + 1; right < claims.length; right += 1) {
      const a = claims[left];
      const b = claims[right];
      if (!a || !b || a.id === b.id || a.value === b.value) continue;
      if (jaccard(a.stems, b.stems) < 0.5 || sharedCount(a.stems, b.stems) < 2) continue;
      const ids = [a.id, b.id].sort();
      const key = ids.join(":");
      if (seen.has(key)) continue;
      seen.add(key);
      conflicts.push({ chunkIds: ids, summary: CONFLICT_SUMMARY });
    }
  }
  return conflicts;
}

function questionParts(question: string): string[] {
  const pieces = question.split(/\s+and\s+/i).map((part) => part.trim()).filter(Boolean);
  if (pieces.length < 2) return [question.trim()];
  const counts = pieces.map((part) => specificStems(part).length);
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (counts.every((count) => count >= 1) && total >= 3) return pieces;
  return [question.trim()];
}

function specificStems(text: string): string[] {
  const stems = [...new Set(tokens(text).map(stem).filter((token) => token.length >= 3 && !STOPWORDS.has(token) && !UNIT_WORDS.has(token) && !GENERIC.has(token)))];
  return stems;
}

function chunkStems(text: string): Set<string> {
  return new Set(tokens(text).map(stem));
}

function tokens(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [];
}

function stem(token: string): string {
  if (/\d/.test(token)) return token;
  if (token.length > 7 && token.endsWith("ment")) {
    const without = token.slice(0, -4);
    return without.length > 5 && without.endsWith("e") ? without.slice(0, -1) : without;
  }
  if (token.length > 5 && token.endsWith("ing")) return token.slice(0, -3);
  if (token.length > 4 && token.endsWith("ed")) return token.slice(0, -2);
  if (token.length > 4 && token.endsWith("ly")) return token.slice(0, -2);
  if (token.length > 4 && token.endsWith("es")) return token.slice(0, -2);
  if (token.length > 4 && token.endsWith("s")) return token.slice(0, -1);
  return token;
}

function hasNumber(chunks: EvidenceChunk[]): boolean {
  return chunks.some((chunk) => /\d/.test(chunk.text));
}

function hasUnit(chunks: EvidenceChunk[]): boolean {
  return chunks.some((chunk) => UNIT_VALUE.test(chunk.text));
}

function hasDate(chunks: EvidenceChunk[]): boolean {
  return chunks.some((chunk) => DATE_VALUE.test(chunk.text));
}

function hasCondition(chunks: EvidenceChunk[]): boolean {
  return chunks.some((chunk) => CONDITION_VALUE.test(chunk.text));
}

function clarificationForPart(part: string): string {
  const cleaned = part.replace(/^[,:\s]+|[,:\s]+$/g, "").replace(/\?+$/, "");
  const clause = cleaned.length > 80 ? `${cleaned.slice(0, 77)}...` : cleaned;
  return `Which part should I answer: ${clause}?`;
}

function chunkRef(chunk: EvidenceChunk): EvidenceChunkRef {
  return {
    id: chunk.id,
    documentId: chunk.documentId,
    pageNumber: chunk.pageNumber,
    chunkIndex: chunk.chunkIndex,
  };
}

function uniqueChunks(chunks: EvidenceChunk[]): EvidenceChunk[] {
  const seen = new Set<string>();
  const unique: EvidenceChunk[] = [];
  for (const chunk of chunks) {
    if (seen.has(chunk.id)) continue;
    seen.add(chunk.id);
    unique.push(chunk);
  }
  return unique;
}

function sharedCount(left: string[], right: string[]): number {
  const other = new Set(right);
  return new Set(left.filter((stem) => other.has(stem))).size;
}

function jaccard(left: string[], right: string[]): number {
  const a = new Set(left);
  const b = new Set(right);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const stem of a) if (b.has(stem)) shared += 1;
  const union = a.size + b.size - shared;
  return union === 0 ? 0 : shared / union;
}
