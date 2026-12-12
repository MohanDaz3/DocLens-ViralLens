import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { NORTHSTAR_PAGES, northstarPdf } from "../test/fixtures/northstar-policy";
import { readPdfDocument } from "../src/modules/documents/pdf-text";

const outputPath = path.resolve(__dirname, "../test/fixtures/northstar-evaluation.pdf");

// northstarPdf() draws each sentence at x=72. The extractor drops the glyphs that
// cross the right edge of the page. x=36 keeps the same text on the page.
const TEXT_ORIGIN = "36 720 Td";

async function main(): Promise<void> {
  const source = northstarPdf();
  const shifted = Buffer.from(source.toString("latin1").replaceAll("72 720 Td", TEXT_ORIGIN), "latin1");
  if (shifted.length !== source.length || !shifted.includes(TEXT_ORIGIN)) {
    throw new Error("The fixture PDF text position could not be moved.");
  }
  await writeFile(outputPath, shifted);
  const stored = await readFile(outputPath);
  const signature = stored.subarray(0, 5).toString("latin1");
  if (signature !== "%PDF-") throw new Error("The file does not start with a PDF signature.");
  const extracted = await readPdfDocument(Uint8Array.from(stored));
  const exactTextMatch = extracted.pages.length === NORTHSTAR_PAGES.length
    && extracted.pages.every((page, index) => page.pageNumber === index + 1 && page.text === NORTHSTAR_PAGES[index]);
  if (!exactTextMatch) throw new Error("Extracted page text does not match the fixture.");
  process.stdout.write(`${JSON.stringify({
    path: outputPath,
    bytes: stored.length,
    signature,
    pages: extracted.pages.length,
    exactTextMatch,
  })}\n`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown error";
  process.stderr.write(`Northstar evaluation PDF was not written: ${message}\n`);
  process.exitCode = 1;
});
