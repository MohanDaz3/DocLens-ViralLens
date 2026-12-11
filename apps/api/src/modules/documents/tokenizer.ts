import { getEncoding, type Tiktoken, type TiktokenEncoding } from "js-tiktoken";

const encoders = new Map<TiktokenEncoding, Tiktoken>();

export function countTokens(text: string, encoding: TiktokenEncoding): number {
  return encoderFor(encoding).encode(text).length;
}

function encoderFor(encoding: TiktokenEncoding): Tiktoken {
  const existing = encoders.get(encoding);
  if (existing) return existing;
  const created = getEncoding(encoding);
  encoders.set(encoding, created);
  return created;
}
