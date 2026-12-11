import { Readable } from "node:stream";
import { HttpError } from "../../utils/http-error";

export async function readBoundedStream(source: Readable, maxBytes: number): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of source) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      size += buffer.length;
      if (size > maxBytes) {
        source.destroy();
        throw new HttpError(413, "This PDF is larger than the upload limit.");
      }
      chunks.push(buffer);
    }
  } catch (error: unknown) {
    source.destroy();
    throw error;
  }
  return new Uint8Array(Buffer.concat(chunks));
}
