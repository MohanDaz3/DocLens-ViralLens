export const CHUNKING_VERSION = "1";

export type ChunkConfig = {
  targetTokens: number;
  overlapTokens: number;
  minTokens: number;
};

export type TextChunk = {
  text: string;
  tokenCount: number;
  characterCount: number;
};

type Piece = {
  text: string;
  tokens: number;
  leading: string;
};

export function chunkPageText(
  text: string,
  config: ChunkConfig,
  countTokens: (value: string) => number,
): TextChunk[] {
  const pieces = piecesFromText(text, config.targetTokens, countTokens);
  if (pieces.length === 0) return [];

  const total = pieces.reduce((sum, piece) => sum + piece.tokens, 0);
  if (total <= config.targetTokens) {
    return [toChunk(join(pieces), countTokens)];
  }

  const groups: Piece[][] = [];
  let start = 0;
  while (start < pieces.length) {
    let end = start;
    let tokens = 0;
    while (end < pieces.length) {
      const piece = pieces[end];
      if (!piece) break;
      if (end > start && tokens + piece.tokens > config.targetTokens) break;
      tokens += piece.tokens;
      end += 1;
      if (tokens >= config.targetTokens) break;
    }
    if (end === start) end = start + 1;

    const slice = pieces.slice(start, end);
    const previous = groups[groups.length - 1];
    const tailTokens = slice.reduce((sum, piece) => sum + piece.tokens, 0);
    if (
      end >= pieces.length &&
      previous &&
      tailTokens < config.minTokens &&
      previous.reduce((sum, piece) => sum + piece.tokens, 0) + tailTokens <= config.targetTokens + config.minTokens
    ) {
      groups[groups.length - 1] = [...previous, ...slice];
      break;
    }

    groups.push(slice);
    if (end >= pieces.length) break;

    let overlapStart = end;
    let overlapTokens = 0;
    while (overlapStart > start + 1 && overlapTokens < config.overlapTokens) {
      overlapStart -= 1;
      overlapTokens += pieces[overlapStart]?.tokens ?? 0;
    }
    const nextStart = overlapStart < end ? overlapStart : end;
    start = nextStart > start ? nextStart : end;
  }

  return groups.map((group) => toChunk(join(group), countTokens));
}

function piecesFromText(
  text: string,
  targetTokens: number,
  countTokens: (value: string) => number,
): Piece[] {
  const paragraphs = text.split(/\n{2,}/);
  const pieces: Piece[] = [];

  for (const paragraph of paragraphs) {
    const sentences = splitSentences(paragraph);
    sentences.forEach((sentence, sentenceIndex) => {
      const parts = splitOversized(sentence, targetTokens, countTokens);
      parts.forEach((part, partIndex) => {
        const leading = pieces.length === 0 ? "" : sentenceIndex === 0 && partIndex === 0 ? "\n\n" : " ";
        pieces.push({ text: part, tokens: Math.max(1, countTokens(part)), leading });
      });
    });
  }

  return pieces;
}

function splitSentences(paragraph: string): string[] {
  const trimmed = paragraph.trim();
  if (!trimmed) return [];
  return trimmed
    .split(/(?<=[.!?])\s+(?=[A-Z])/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}

function splitOversized(
  sentence: string,
  targetTokens: number,
  countTokens: (value: string) => number,
): string[] {
  if (countTokens(sentence) <= targetTokens) return [sentence];
  const words = sentence.split(/\s+/).filter((word) => word.length > 0);
  const parts: string[] = [];
  let current: string[] = [];

  for (const word of words) {
    const next = current.length === 0 ? word : `${current.join(" ")} ${word}`;
    if (current.length > 0 && countTokens(next) > targetTokens) {
      parts.push(current.join(" "));
      current = [word];
      continue;
    }
    current.push(word);
  }

  if (current.length > 0) parts.push(current.join(" "));
  return parts.length > 0 ? parts : [sentence];
}

function join(pieces: readonly Piece[]): string {
  return pieces.map((piece, index) => (index === 0 ? piece.text : `${piece.leading}${piece.text}`)).join("");
}

function toChunk(text: string, countTokens: (value: string) => number): TextChunk {
  return {
    text,
    tokenCount: countTokens(text),
    characterCount: text.length,
  };
}
