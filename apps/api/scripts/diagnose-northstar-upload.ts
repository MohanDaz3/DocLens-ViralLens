import mongoose, { Types } from "mongoose";
import { connectToDatabase, disconnectFromDatabase } from "../src/config/database";
import { DatabaseConnectionError } from "../src/config/database-error";
import { env } from "../src/config/env";
import { inspectKeywordIndex, inspectVectorIndex, type SearchIndexRecord } from "../src/diagnostics/readiness";
import { PDF_BUCKET_NAME } from "../src/storage/gridfs-storage";
import { NORTHSTAR_PAGES } from "../test/fixtures/northstar-policy";

const FILENAME = "northstar-evaluation.pdf";
const silentLog = { info() {}, error() {} };

function maskId(id: string): string {
  if (id.length < 8) return "********";
  return `${id.slice(0, 4)}…${id.slice(-4)}`;
}

function shortId(id: string): string {
  return id.length <= 8 ? id : `${id.slice(0, 4)}…${id.slice(-4)}`;
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function readQueryable(index: SearchIndexRecord | null): boolean | null {
  if (!index || !("queryable" in index)) return null;
  return typeof index.queryable === "boolean" ? index.queryable : null;
}

function statusOf(value: unknown): string | null {
  if (!value || typeof value !== "object" || !("status" in value)) return null;
  const status = (value as { status?: unknown }).status;
  return typeof status === "string" ? status : null;
}

function toBytes(value: unknown): Uint8Array {
  if (!value) return new Uint8Array();
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return value;
  if (typeof value === "object" && value !== null && "buffer" in value) {
    const nested = (value as { buffer?: unknown }).buffer;
    if (Buffer.isBuffer(nested)) return nested;
    if (nested instanceof Uint8Array) return nested;
    if (nested instanceof ArrayBuffer) return new Uint8Array(nested);
  }
  if (typeof value === "object" && value !== null && "value" in value) {
    return toBytes((value as { value?: unknown }).value);
  }
  return new Uint8Array();
}

function diffHint(actual: string, expected: string): string {
  if (actual === expected) return "exact";
  const a = normalizeWhitespace(actual);
  const e = normalizeWhitespace(expected);
  if (a === e) return "exact_after_whitespace_normalize";
  if (!actual.trim()) return "empty";
  if (a.includes(e) || e.includes(a)) return "partial_overlap";
  return `mismatch_len_actual_${actual.length}_expected_${expected.length}`;
}

async function listIndexes(collectionName: string): Promise<SearchIndexRecord[] | null> {
  try {
    const collection = mongoose.connection.collection(collectionName);
    const cursor = collection.listSearchIndexes();
    const indexes: SearchIndexRecord[] = [];
    for await (const index of cursor) {
      indexes.push(index as SearchIndexRecord);
    }
    return indexes;
  } catch {
    return null;
  }
}

async function main(): Promise<number> {
  await connectToDatabase(undefined, silentLog);
  try {
    const docs = await mongoose.connection.collection("documents").find({
      originalName: FILENAME,
    }).toArray();

    if (docs.length === 0) {
      process.stdout.write(`${JSON.stringify({
        blocked: true,
        reason: "zero_matches",
        filename: FILENAME,
        documentCountMatchingName: 0,
      }, null, 2)}\n`);
      return 2;
    }

    if (docs.length > 1) {
      process.stdout.write(`${JSON.stringify({
        blocked: true,
        reason: "multiple_matches",
        filename: FILENAME,
        documentCountMatchingName: docs.length,
        matches: docs.map((document) => ({
          id: String(document._id),
          ownerMasked: maskId(String(document.owner)),
          status: document.status,
          createdAt: document.createdAt,
        })),
      }, null, 2)}\n`);
      return 2;
    }

    const document = docs[0]!;
    const documentId = document._id as Types.ObjectId;
    const owner = document.owner as Types.ObjectId;
    const storageKey = typeof document.storageKey === "string" ? document.storageKey : "";
    const storageKeyType = Types.ObjectId.isValid(storageKey) ? "ObjectId" : (storageKey ? "string" : "missing");

    let gridfs: Record<string, unknown> = { exists: false };
    if (document.storageProvider === "gridfs" && Types.ObjectId.isValid(storageKey)) {
      const files = mongoose.connection.db!.collection(`${PDF_BUCKET_NAME}.files`);
      const file = await files.findOne({ _id: new Types.ObjectId(storageKey) });
      if (!file) {
        gridfs = { exists: false, bucket: PDF_BUCKET_NAME };
      } else {
        const chunks = mongoose.connection.db!.collection(`${PDF_BUCKET_NAME}.chunks`);
        const first = await chunks.findOne(
          { files_id: file._id, n: 0 },
          { projection: { data: 1 } },
        );
        const headerBytes = toBytes(first?.data).subarray(0, 5);
        const header = Buffer.from(headerBytes).toString("utf8");
        gridfs = {
          exists: true,
          bucket: PDF_BUCKET_NAME,
          storedLength: file.length,
          lengthMatchesDocument: Number(file.length) === Number(document.size),
          pdfSignatureValid: header === "%PDF-",
          pdfSignatureCheckedBytes: headerBytes.length,
          contentType: file.contentType ?? null,
          filenamePresent: typeof file.filename === "string" && file.filename.length > 0,
        };
      }
    } else {
      gridfs = {
        exists: false,
        bucket: PDF_BUCKET_NAME,
        reason: document.storageProvider !== "gridfs" ? "non_gridfs_provider" : "invalid_storage_key",
      };
    }

    const pages = await mongoose.connection.collection("documentPages").find(
      { documentId, owner },
      { projection: { pageNumber: 1, text: 1, characterCount: 1, hasExtractableText: 1 } },
    ).sort({ pageNumber: 1 }).toArray();

    const pageReports = NORTHSTAR_PAGES.map((expected, index) => {
      const pageNumber = index + 1;
      const page = pages.find((row) => row.pageNumber === pageNumber);
      const text = typeof page?.text === "string" ? page.text : "";
      const match = diffHint(text, expected);
      return {
        pageNumber,
        present: Boolean(page),
        nonEmpty: text.trim().length > 0,
        characterCount: typeof page?.characterCount === "number" ? page.characterCount : null,
        hasExtractableText: page?.hasExtractableText === true,
        fixtureMatch: match,
      };
    });

    const unexpectedPages = pages
      .filter((page) => typeof page.pageNumber !== "number" || page.pageNumber < 1 || page.pageNumber > 4)
      .map((page) => page.pageNumber);

    const chunks = await mongoose.connection.collection("documentChunks").find(
      { documentId, owner },
      {
        projection: {
          pageNumber: 1,
          chunkIndex: 1,
          text: 1,
          tokenCount: 1,
          embeddingStatus: 1,
          embeddingModel: 1,
          embeddingDimensions: 1,
          embedding: 1,
        },
      },
    ).sort({ pageNumber: 1, chunkIndex: 1 }).toArray();

    const chunkReports = chunks.map((chunk) => {
      const text = typeof chunk.text === "string" ? chunk.text : "";
      const pageNumber = typeof chunk.pageNumber === "number" ? chunk.pageNumber : null;
      const expected = pageNumber && pageNumber >= 1 && pageNumber <= NORTHSTAR_PAGES.length
        ? NORTHSTAR_PAGES[pageNumber - 1]!
        : null;
      const embedding = Array.isArray(chunk.embedding) ? chunk.embedding : null;
      return {
        idShort: shortId(String(chunk._id)),
        pageNumber,
        chunkIndex: chunk.chunkIndex ?? null,
        tokenCount: typeof chunk.tokenCount === "number" ? chunk.tokenCount : null,
        nonEmpty: text.trim().length > 0,
        fixtureMatch: expected == null ? "no_expected_page" : diffHint(text, expected),
        embeddingStatus: chunk.embeddingStatus ?? null,
        embeddingModel: chunk.embeddingModel ?? null,
        embeddingDimensionsField: chunk.embeddingDimensions ?? null,
        vectorLength: embedding ? embedding.length : 0,
        hasVector: Boolean(embedding && embedding.length > 0),
        dims768: embedding?.length === 768,
      };
    });

    const withEmbeddings = chunkReports.filter((chunk) => chunk.hasVector).length;
    const readyEmbeddings = chunkReports.filter((chunk) => chunk.embeddingStatus === "ready" && chunk.dims768).length;
    const models = [...new Set(chunkReports.map((chunk) => chunk.embeddingModel).filter(Boolean))];
    const dims = [...new Set(chunkReports.map((chunk) => chunk.vectorLength).filter((value) => value > 0))];

    const indexes = await listIndexes("documentChunks");
    const vector = inspectVectorIndex(indexes, env.VECTOR_SEARCH_INDEX);
    const keyword = inspectKeywordIndex(indexes, env.KEYWORD_SEARCH_INDEX);
    const vectorRaw = indexes?.find((index) => index.name === env.VECTOR_SEARCH_INDEX) ?? null;
    const keywordRaw = indexes?.find((index) => index.name === env.KEYWORD_SEARCH_INDEX) ?? null;

    const pagesExact = pageReports.every((page) =>
      page.fixtureMatch === "exact" || page.fixtureMatch === "exact_after_whitespace_normalize");
    const chunksExact = chunkReports.length > 0 && chunkReports.every((chunk) =>
      chunk.fixtureMatch === "exact" || chunk.fixtureMatch === "exact_after_whitespace_normalize");
    const allChunksEmbedded = chunkReports.length > 0
      && withEmbeddings === chunkReports.length
      && readyEmbeddings === chunkReports.length
      && dims.every((value) => value === 768);

    const readiness = {
      documentUnambiguous: true,
      originalPdfExists: gridfs.exists === true && gridfs.lengthMatchesDocument === true && gridfs.pdfSignatureValid === true,
      fourPagesMatchFixture: pages.length === 4 && unexpectedPages.length === 0 && pagesExact,
      chunksMatchExpected: chunksExact,
      embeddingsValid: allChunksEmbedded && statusOf(document.embedding) === "ready",
      vectorIndexReady: vector.status === "ready",
      keywordIndexReady: keyword.status === "ready",
      ownerDocumentFiltersObjectId: true,
    };

    const searchReady = Object.values(readiness).every(Boolean);

    process.stdout.write(`${JSON.stringify({
      blocked: false,
      document: {
        id: String(documentId),
        ownerMasked: maskId(String(owner)),
        originalName: document.originalName,
        sanitizedFilename: document.originalName,
        mimeType: document.mimeType,
        size: document.size,
        storageProvider: document.storageProvider,
        storageKeyType,
        extractionStatus: document.status,
        pageCount: document.pageCount ?? null,
        processingTotalPages: (document.processing as { totalPages?: number } | undefined)?.totalPages ?? null,
        chunkingStatus: statusOf(document.chunking),
        chunking: document.chunking ?? null,
        embeddingStatus: statusOf(document.embedding),
        embedding: document.embedding ?? null,
        createdAt: document.createdAt,
        updatedAt: document.updatedAt,
      },
      gridfs,
      pages: {
        total: pages.length,
        unexpectedPageNumbers: unexpectedPages,
        reports: pageReports,
        allExactOrWhitespaceNormalized: pagesExact,
      },
      chunks: {
        total: chunks.length,
        configHint: {
          targetTokens: env.CHUNK_TARGET_TOKENS,
          overlapTokens: env.CHUNK_OVERLAP_TOKENS,
          minTokens: env.CHUNK_MIN_TOKENS,
        },
        reports: chunkReports,
        allExactOrWhitespaceNormalized: chunksExact,
      },
      embeddings: {
        totalChunks: chunkReports.length,
        withEmbeddings,
        withoutEmbeddings: chunkReports.length - withEmbeddings,
        readyWith768: readyEmbeddings,
        models,
        observedDimensions: dims,
        allExpected768: dims.length > 0 && dims.every((value) => value === 768),
        documentEmbeddingStatus: statusOf(document.embedding),
        statusAgreesWithVectors: statusOf(document.embedding) === "ready" && allChunksEmbedded,
      },
      indexes: {
        vector: {
          name: env.VECTOR_SEARCH_INDEX,
          inspection: vector,
          rawStatus: vectorRaw?.status ?? null,
          queryable: readQueryable(vectorRaw),
        },
        keyword: {
          name: env.KEYWORD_SEARCH_INDEX,
          inspection: keyword,
          rawStatus: keywordRaw?.status ?? null,
          queryable: readQueryable(keywordRaw),
        },
      },
      readiness,
      searchReady,
      note: "No vector/keyword search queries and no Gemini generation were executed.",
    }, null, 2)}\n`);

    return searchReady ? 0 : 1;
  } finally {
    await disconnectFromDatabase(undefined, silentLog);
  }
}

main().then((code) => {
  process.exitCode = code;
}).catch((error: unknown) => {
  if (error instanceof DatabaseConnectionError) {
    process.stderr.write(`Diagnostic failed (${error.failure.category}, ${error.failure.code ?? "none"}).\n`);
  } else {
    process.stderr.write(`Diagnostic failed (${error instanceof Error ? error.name : "Error"}).\n`);
  }
  process.exitCode = 1;
});
