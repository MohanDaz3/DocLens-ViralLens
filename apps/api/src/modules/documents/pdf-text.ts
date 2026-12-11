import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const EXTRACTION_VERSION = "1";

const nodeRequire = createRequire(__filename);

type PdfTextItem = {
  str?: string;
  transform?: number[];
  hasEOL?: boolean;
};

type PdfPage = {
  getTextContent(params: {
    includeMarkedContent: boolean;
    disableNormalization: boolean;
  }): Promise<{ items: PdfTextItem[] }>;
  cleanup(): void;
};

type PdfDocument = {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfPage>;
  cleanup(): void;
};

type PdfLoadingTask = {
  promise: Promise<PdfDocument>;
  destroy(): Promise<void>;
};

type PdfjsModule = {
  getDocument(src: Record<string, unknown>): PdfLoadingTask;
  GlobalWorkerOptions: { workerSrc: string };
};

export type ReadPdfPage = {
  pageNumber: number;
  text: string;
};

let pdfjsModule: PdfjsModule | undefined;
let standardFontDataUrl: string | undefined;
let cMapUrl: string | undefined;

export function assemblePageText(items: readonly PdfTextItem[]): string {
  const lines: string[] = [];
  let line = "";
  let lastY: number | undefined;

  const flush = () => {
    lines.push(line.replace(/[ \t]+$/g, ""));
    line = "";
  };

  for (const item of items) {
    if (typeof item.str !== "string" || item.str.length === 0) continue;
    const rawY = item.transform?.[5];
    const y = typeof rawY === "number" ? rawY : undefined;
    const movedLine = y !== undefined && lastY !== undefined && Math.abs(y - lastY) > 2;
    if (movedLine && line.length > 0) flush();
    if (!movedLine && line.length > 0 && !line.endsWith(" ") && !item.str.startsWith(" ")) {
      line += " ";
    }
    line += item.str;
    if (y !== undefined) lastY = y;
    if (item.hasEOL && line.length > 0) flush();
  }
  if (line.length > 0) flush();
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function loadPdfjs(): Promise<PdfjsModule> {
  if (!pdfjsModule) {
    const loaded = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as PdfjsModule;
    loaded.GlobalWorkerOptions.workerSrc = pathToFileURL(
      nodeRequire.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"),
    ).href;
    const cMapDir = path.dirname(nodeRequire.resolve("pdfjs-dist/cmaps/78-EUC-H.bcmap"));
    const fontDir = path.dirname(nodeRequire.resolve("pdfjs-dist/standard_fonts/FoxitSerif.pfb"));
    cMapUrl = pathToFileURL(`${cMapDir}${path.sep}`).href;
    standardFontDataUrl = pathToFileURL(`${fontDir}${path.sep}`).href;
    pdfjsModule = loaded;
  }
  return pdfjsModule;
}

export async function readPdfDocument(bytes: Uint8Array): Promise<{ pages: ReadPdfPage[] }> {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    data: bytes,
    verbosity: 0,
    isEvalSupported: false,
    cMapUrl,
    cMapPacked: true,
    standardFontDataUrl,
    disableWorkerRendering: true,
  });
  const document = await task.promise;
  const pages: ReadPdfPage[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      try {
        const content = await page.getTextContent({
          includeMarkedContent: false,
          disableNormalization: false,
        });
        pages.push({
          pageNumber,
          text: assemblePageText(content.items),
        });
      } finally {
        page.cleanup();
      }
    }
  } finally {
    document.cleanup();
    await task.destroy();
  }
  return { pages };
}
