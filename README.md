# DocsLens

DocsLens is an AI-powered document intelligence platform. Upload a PDF, read the extracted pages, prepare sections, generate embeddings, search those sections, and ask a question that is answered from them.

Authentication, PDF upload, GridFS storage, text extraction, section chunking, Gemini embeddings, semantic retrieval, and grounded question answering are implemented. Retrieval finds matching sections. Question answering writes a short answer from those sections and cites the PDF pages. Chat history is not implemented.

## Technology stack

- npm workspaces
- Next.js (App Router), React, TypeScript, Tailwind CSS, ESLint
- Express, TypeScript, Zod, Helmet, CORS, Pino
- MongoDB Atlas via Mongoose

## Folder structure

```
apps/
  web/          Next.js frontend
  api/          Express API
    src/
      config/
      controllers/
      middleware/
      models/
      routes/
      services/
      utils/
      app.ts
      server.ts
docs/           Project documentation
```

## Prerequisites

- Node.js 22 or newer
- npm 10 or newer
- A MongoDB Atlas cluster

## Installation

```bash
git clone https://github.com/MohanDaz3/DocLens-ViralLens.git
cd DocLens-ViralLens
npm install
cp .env.example .env
cp apps/web/.env.example apps/web/.env.local
```

On Windows PowerShell:

```powershell
Copy-Item .env.example .env
Copy-Item apps/web/.env.example apps/web/.env.local
```

The example files contain placeholders only. The API will not start until `MONGODB_URI` is a real connection string. Do not commit `.env` or `.env.local`.

## Development commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run the web app and API together |
| `npm run dev:web` | Run only the Next.js app (http://localhost:3000) |
| `npm run dev:api` | Run only the API (http://localhost:4000) |
| `npm run build` | Build both applications |
| `npm run lint` | Lint the frontend |
| `npm test` | Run the API tests |

Health check:

```bash
curl http://localhost:4000/api/health
```

Expected response:

```json
{
  "success": true,
  "message": "DocsLens API is running",
  "database": { "status": "connected" },
  "timestamp": "ISO_TIMESTAMP"
}
```

The API listens only after MongoDB connects. If that connection drops later, the same route returns HTTP 503 with `"database": { "status": "disconnected" }`. `SIGINT` and `SIGTERM` close the HTTP server and the MongoDB connection.

## Environment setup

Copy the root `.env.example` to `.env`. Copy `apps/api/.env.example` to `apps/api/.env` and set `GEMINI_API_KEY` only in that file. The API reads both files on startup and validates them with Zod. The key is never sent to the browser.

| Variable | Used now | Purpose |
| --- | --- | --- |
| `PORT` | Yes | API port. Defaults to `4000`. |
| `NODE_ENV` | Yes | `development`, `test`, or `production`. |
| `WEB_ORIGIN` | Yes | Browser origin allowed by CORS. |
| `MONGODB_URI` | Yes | MongoDB Atlas connection string. Required at startup. |
| `JWT_ACCESS_SECRET` | Yes | Random secret, at least 32 characters. Must differ from the refresh secret. Signs access tokens. |
| `JWT_REFRESH_SECRET` | Yes | Random secret, at least 32 characters. Must differ from the access secret. Kept separate from the access secret. |
| `JWT_ACCESS_EXPIRES_IN` | Yes | Access token lifetime. Defaults to `15m`. |
| `JWT_REFRESH_EXPIRES_IN` | Yes | Refresh token lifetime. Defaults to `7d`. |
| `JWT_ISSUER` | Yes | Access token issuer. Defaults to `doculens-api`. |
| `JWT_AUDIENCE` | Yes | Access token audience. Defaults to `doculens-web`. |
| `COOKIE_SAME_SITE` | Yes | `lax`, `strict`, or `none`. Defaults to `lax`. Use `none` for separate production sites. |
| `COOKIE_SECURE` | Yes | `true` or `false`. Defaults to `true` in production and `false` otherwise. Must be `true` when SameSite is `none`. |
| `COOKIE_DOMAIN` | No | Optional cookie domain. Leave empty for the current host. |
| `GEMINI_API_KEY` | Yes, for embeddings | Google Gemini API key. Set it only in `apps/api/.env`. The API starts without it. Embedding requests fail until it is set. |
| `GEMINI_EMBEDDING_MODEL` | Yes | Defaults to `gemini-embedding-001`. |
| `GEMINI_EMBEDDING_DIMENSIONS` | Yes | Must be `768`. |
| `EMBEDDING_BATCH_SIZE` | Yes | Texts per Gemini request. Defaults to `8`. |
| `EMBEDDING_CONCURRENCY` | Yes | Requests in flight. Defaults to `1`. |
| `EMBEDDING_BATCH_DELAY_MS` | Yes | Pause between batches. Defaults to `1000`. |
| `EMBEDDING_TIMEOUT_MS` | Yes | Request timeout. Defaults to `20000`. |
| `EMBEDDING_MAX_RETRIES` | Yes | Extra attempts after the first try for rate limits and temporary failures. Defaults to `3`. |
| `VECTOR_SEARCH_INDEX` | Yes | Atlas Vector Search index name. Defaults to `documentChunks_vector`. |
| `VECTOR_SEARCH_NUM_CANDIDATES` | Yes | Candidates considered for each search. Defaults to `150`. Maximum `1000`. Must be at least `VECTOR_SEARCH_MAX_LIMIT`. |
| `VECTOR_SEARCH_DEFAULT_LIMIT` | Yes | Sections returned when the request omits `limit`. Defaults to `5`. |
| `VECTOR_SEARCH_MAX_LIMIT` | Yes | Largest `limit` a request may ask for. Defaults to `10`. Maximum `20`. |
| `VECTOR_SEARCH_TIMEOUT_MS` | Yes | Aggregation time limit. Defaults to `10000`. |
| `KEYWORD_SEARCH_INDEX` | Yes | Atlas Search index name. Defaults to `documentChunks_text`. |
| `HYBRID_SEARCH_ENABLED` | Yes | Combine semantic and keyword retrieval for questions. Defaults to `true`. |
| `HYBRID_SEMANTIC_CANDIDATES` | Yes | Vector hits considered before fusion. Defaults to `20`. |
| `HYBRID_KEYWORD_CANDIDATES` | Yes | Keyword hits considered before fusion. Defaults to `20`. |
| `HYBRID_RRF_K` | Yes | Reciprocal rank fusion constant. Defaults to `60`. |
| `GEMINI_GENERATION_MODEL` | Yes | Answer model. Defaults to `gemini-3.5-flash`. Independent of the embedding model. |
| `GEMINI_GENERATION_TEMPERATURE` | Yes | Sampling temperature for answers. Defaults to `0.2`. |
| `GEMINI_MAX_OUTPUT_TOKENS` | Yes | Maximum answer tokens. Defaults to `1024`. |
| `GEMINI_GENERATION_TIMEOUT_MS` | Yes | Answer request deadline. Defaults to `30000`. The same value is the abort signal and the SDK HTTP timeout. |
| `GEMINI_THINKING_BUDGET` | Yes | Thinking token budget. Defaults to `0`, which turns thinking off. |
| `GEMINI_INCLUDE_THOUGHTS` | Yes | Whether thought text is returned. Defaults to `false`. |
| `GEMINI_GENERATION_MAX_ATTEMPTS` | Yes | Generation attempts, including the first. Defaults to `2`. Only 429 and 503 can use the extra attempt, and only inside the deadline. |
| `CONVERSATION_HISTORY_TURNS` | Yes | Completed messages included as conversation context. Defaults to `6`. Range `1`–`12`. |
| `CONVERSATION_STALE_MS` | Yes | Age after which a pending answer is stored as failed with category `interrupted`. Defaults to `45000`. |
| `RAG_NUM_CANDIDATES` | Yes | Vector candidates considered before the answer. Defaults to `150`. |
| `RAG_MAX_CHUNKS` | Yes | Maximum sections sent to the answer model. Defaults to `4`. |
| `RAG_MIN_SCORE` | Yes | Minimum cosine similarity. Defaults to `0.5`. |
| `RAG_MAX_CONTEXT_CHARS` | Yes | Character budget for retrieved sections. Defaults to `12000`. |
| `RAG_MAX_QUESTION_CHARS` | Yes | Maximum question length. Defaults to `2000`. |
| `RAG_EXCERPT_CHARS` | Yes | Citation excerpt length. Defaults to `280`. |
| `DOCUMENT_STORAGE_PROVIDER` | Yes | Must be `gridfs`. PDFs are stored in MongoDB GridFS. |
| `MAX_DOCUMENT_SIZE_MB` | Yes | Application upload limit. Defaults to `20`. |

The web app reads `NEXT_PUBLIC_API_URL` from `apps/web/.env.local`.

`PORT`, `NODE_ENV`, `WEB_ORIGIN`, `JWT_ACCESS_EXPIRES_IN`, and `JWT_REFRESH_EXPIRES_IN` have defaults. `MONGODB_URI`, `JWT_ACCESS_SECRET`, and `JWT_REFRESH_SECRET` do not. Generate the two secrets with a cryptographic random string of at least 32 characters, and use a different value for each. Variables that are not used yet may be left empty.

## Authentication

Passwords are stored only as bcrypt hashes. Each account has one refresh session. A new login replaces that session.

The access token is a JWT signed with `JWT_ACCESS_SECRET`. It expires in about 15 minutes, carries the user id and role, and is checked for issuer, audience, signature, and expiry. The browser keeps it in memory only. It is sent as `Authorization: Bearer`.

The refresh token is a random 32-byte value. The API stores only its SHA-256 hash, plus the previous hash so a reused token can be detected. The raw token is set as the HttpOnly cookie `doculens_refresh` on path `/api/auth`. It is not returned in JSON and is not written to localStorage or sessionStorage.

`POST /api/auth/refresh` reads that cookie, atomically replaces the hash, and returns a new access token. A second request that still presents the token just rotated receives `401` during a 15-second grace window and does not revoke the new session. After that window, presenting the old token revokes the session. Logout clears the hash and the cookie. Logout still succeeds when the cookie is missing or already invalid.

`GET /api/auth/me` requires a valid access token and returns the safe profile. `/` sends a signed-in person to `/home` and everyone else to `/login`. `/home` is the library. It calls this endpoint, refreshing once if needed, and sends anonymous visitors to `/login`.

For separate Vercel projects, set `WEB_ORIGIN` to the frontend origin, `COOKIE_SAME_SITE=none`, and `COOKIE_SECURE=true`. Do not use a wildcard CORS origin. Localhost can keep `lax` and `COOKIE_SECURE=false` because the two ports are the same site.

Limitation: one refresh session exists per user, so signing in elsewhere replaces the previous refresh cookie. The access token cannot be revoked before it expires. The grace window avoids treating two overlapping refresh requests as theft, but it also means a stolen token replayed within 15 seconds of a legitimate refresh is rejected without revoking the new session.

## Documents

Signed-in users upload PDFs from `/home`. `POST /api/documents` accepts one multipart field named `file`, checks the declared type `application/pdf` and the `%PDF-` signature, then streams the file into MongoDB GridFS. The `documents` collection stores the metadata. `storageKey` is the GridFS file id and is omitted from API responses. `GET /api/documents` and `GET /api/documents/:id` return only that user's documents. There is no public download URL.

GridFS uses the existing Mongoose connection and the bucket name `pdfFiles`. MongoDB creates `pdfFiles.files` and `pdfFiles.chunks`. The bucket object is cached for the current database handle and created again after a reconnect. A cold start does not reuse an in-memory bucket. `DELETE /api/documents/:id` deletes the GridFS file first, then the metadata. A failed GridFS delete keeps the metadata so the request can be retried. A missing GridFS file is treated as already gone, and the metadata is still removed. A legacy record whose `storageProvider` is `local` is not sent to GridFS.

The upload parser reads the multipart body as a stream. The first chunk is checked for the PDF signature, and the rest is piped into GridFS, which splits it into chunks. The application limit is `MAX_DOCUMENT_SIZE_MB` (default 20). GridFS can store files larger than MongoDB's 16 MB document limit, but that does not raise Vercel's HTTP request-body limit. A Vercel deployment still needs a later direct-to-storage upload for files near that platform limit.

### Local files from the previous storage provider

Earlier development uploads, if any, used `storageProvider: "local"` and a filename storage key. Those keys are not GridFS ids. The API will not read or delete them as GridFS files, and it will not delete the old files on disk. To migrate one record manually:

1. Find `documents` where `storageProvider` is `local`.
2. Read the file from the old upload directory using `storedName`, not a path supplied by the client.
3. Upload those bytes to the `pdfFiles` bucket.
4. After the new file can be streamed back successfully, set `storageKey` to the GridFS id, `storageProvider` to `gridfs`, and `storedName` to the sanitized filename.
5. Only then delete the local original.

No automatic migration runs. If `documents` contains no `storageProvider: "local"` records, there is nothing to copy.

## PDF text extraction

After a PDF is stored, the library calls `POST /api/documents/:id/process` and waits for that request to finish. The upload response stays `uploaded`. Extraction is not started with a background promise, because a Vercel function can stop when the upload response is sent.

`extractDocument` in `apps/api/src/modules/documents/pdf-extraction.service.ts` does the work. It does not read an Express request or response. A future worker can call that function with a document id. This milestone does not add Redis, BullMQ, or another queue.

The service loads the original PDF from GridFS through the existing storage abstraction and the document's stored file id. It never accepts a GridFS id from the client. PDF.js needs random access to the file, so the bytes are buffered up to `MAX_DOCUMENT_SIZE_MB`. GridFS itself can hold larger files, and Vercel's HTTP body limit is still separate.

The API uses `pdfjs-dist` 6.5.438 through `pdfjs-dist/legacy/build/pdf.mjs`. That package requires Node.js `>=22.13.0` or `>=24`. This workspace uses Node.js 22.18. On Node, PDF.js disables its worker thread and imports `pdfjs-dist/legacy/build/pdf.worker.mjs` on the main thread. The API sets that worker path to the file shipped inside the package. It does not use a browser worker, the PDF viewer, or a canvas renderer. CMap and standard font files are also read from the installed package.

Each page is stored as one record in `documentPages`, with the original page number, the extracted text, the character count, and whether any text was found. The unique index is `{ documentId, pageNumber }`. Another index is `{ owner, documentId }`. The page owner is copied from the document record.

Statuses move from `uploaded` to `processing`, then to `ready`, `ocr_required`, or `failed`. A second request while status is `processing` returns 409. A document that is already `ready` is returned as it is. An old attempt cannot overwrite a newer one, because the final write matches the attempt id stored when processing started. If page records are only partly saved, those rows are removed and the document is marked `failed`. It is not marked `ready` unless every page row was saved.

A page with no extractable text is stored with empty text. If every page is empty, the document status is `ocr_required` and the message says OCR is not available. OCR is not implemented. If some pages have text and others do not, the document is `ready`, the empty pages are kept, and `pagesRequiringOcr` lists those page numbers.

`GET /api/documents/:id/pages` returns the signed-in user's pages in ascending page order. `GET /api/documents/:id/processing-status` returns the status and summary. Another user's document returns 404. Responses omit storage keys and GridFS ids.

`DELETE /api/documents/:id` deletes the GridFS file, then the `documentPages` rows for that owner and document, then the metadata. If GridFS deletion fails, the metadata and page text stay so the user can retry. If page deletion fails after the file is gone, the metadata stays and the API returns an error. A missing GridFS file is treated as already gone.

On Vercel, both the upload request and the process request must finish inside the function lifetime. There is no durable job. If the process request is killed, the document can remain `processing`, and a retry returns 409 until a future worker resets that stale row. The original PDF remains in GridFS.

## Text sections

Chunking reads the text already stored in `documentPages`. It does not open the PDF again. A page with no extractable text is skipped. Text from two pages is never merged into one section, so each section keeps the original page number.

Sections are packed inside a page to about `CHUNK_TARGET_TOKENS` (default 800) using the tiktoken `cl100k_base` encoding. `CHUNK_OVERLAP_TOKENS` (default 120) repeats the tail of the previous section when the next section starts, on sentence boundaries. `CHUNK_MIN_TOKENS` (default 40) keeps a short trailing fragment with the previous section. A short page is still stored as one section. `CHUNK_ENCODING` can be `cl100k_base` or `o200k_base`.

The tokenizer is `js-tiktoken`, a JavaScript tiktoken encoder. Token counts are not estimated from character length.

Each section is one record in `documentChunks`: document, owner, page number, chunk index, text, character count, token count, extraction version, and chunking version. The unique index is `{ documentId, pageNumber, chunkIndex }`. The owner is copied from the document. The hidden `embedding` array is filled by the embedding step below and is omitted from API responses.

Chunking has its own summary on the document: `pending`, `processing`, `ready`, `failed`, or `skipped`. Extraction status stays `ready` or `ocr_required`. A second request while chunking is `processing` returns 409. Running it again replaces the previous sections instead of duplicating them. An old attempt cannot finish after a newer attempt has claimed the document. If a save fails, that attempt's rows are removed and chunking is `failed`. The document is not marked ready for sections unless every row was saved. Replacing sections also clears the embedding summary, because those vectors belonged to the deleted rows.

`POST /api/documents/:id/chunk` prepares sections. `GET /api/documents/:id/chunks` returns them in page and chunk order. `GET /api/documents/:id/chunking-status` returns the summary. Another user's document returns 404.

`DELETE /api/documents/:id` deletes the GridFS file, then `documentChunks` (including any stored vectors), then `documentPages`, then the metadata. If chunk deletion fails after the file is gone, the metadata and pages stay so the user can retry.

A future worker calls `chunkDocument` with a document id. It does not use Express. Re-chunking deletes the previous rows, which also drops embeddings stored on them. A killed request can leave chunking `processing` until that row is reset. Do not reset it while a writer might still be replacing rows.

## Embeddings

Embeddings are a separate step from extraction and chunking. `embedDocument(documentId)` loads the owner's chunks and fills vectors for sections that are missing or failed. It does not read the PDF, re-chunk the text, or delete chunk rows.

The provider is `@google/genai`. Document sections use task type `RETRIEVAL_DOCUMENT`. A query helper uses `RETRIEVAL_QUERY` for a later retrieval step. The model is `gemini-embedding-001` and every vector must be exactly 768 finite numbers. The API asks Gemini for that size with `outputDimensionality`. This service does not shorten or pad a vector to force the length. Similarity for the Atlas index is cosine. The provider lives in `apps/api/src/services/embeddings`, so a later worker can call the same functions without Express.

Chunk rows store `embeddingStatus` (`pending`, `processing`, `ready`, or `failed`), `embeddingModel`, `embeddingDimensions`, `embeddingVersion`, and `embeddedAt`. The vector and the attempt id stay hidden. Existing rows with no embedding stay valid and are treated as pending. The document stores a summary with the same status, the counts, the model, the dimensions, and the completion time. It does not store the vectors or the API key.

`POST /api/documents/:id/embed` runs the job and returns that summary. `GET /api/documents/:id/embedding-status` returns the same summary with live counts, so the document page can show progress. Both require the signed-in owner. Another user's document returns 404. An invalid id returns 400. A second embed request while one is `processing` returns 409. Sections must already be ready.

Requests are sent in batches of `EMBEDDING_BATCH_SIZE` (default 8) with `EMBEDDING_CONCURRENCY` (default 1) and a pause of `EMBEDDING_BATCH_DELAY_MS` (default 1 second). Those defaults stay near a conservative free-tier pace. Google AI Studio quotas change, so check the current Gemini embedding quota there if you raise the batch size. Rate limits and temporary failures retry with exponential backoff and jitter. A `Retry-After` header sets the wait, capped at 60 seconds. Authentication and rejected requests are not retried. If one text in a batch is invalid, the valid vectors from that batch are still saved. A failure does not remove a vector that was already saved. Running embed again sends only missing and failed sections.

The SDK's own retries are turned off (`attempts: 1`) so this retry policy is the only one. Each request times out after `EMBEDDING_TIMEOUT_MS` (default 20 seconds).

If the request is killed while the summary is `processing`, it stays there and further embed requests return 409. This milestone does not reset that row automatically. Reset it only when no writer is still saving vectors.

The document page shows the embedding status when sections are ready. The button says `Generate embeddings`. While the job runs it says `Generating embeddings…` and polls the status endpoint. Completed, partial, and failed results stay on the page. The retry uses the same button. Vectors and the API key are not stored in the browser.

Semantic search is a separate step. It uses the query embedding helper and the Atlas index below. It returns matching sections and does not write an answer.

### Atlas Vector Search

The application does not create the vector index. A normal MongoDB index is not a vector search index. Embedding generation works before the index exists. Search does not fall back to ordinary MongoDB text search when the index is missing or not Active. Create it in the Atlas UI:

1. Open the cluster, then Atlas Search, then Create Search Index.
2. Choose Atlas Vector Search and the JSON editor.
3. Select the `doculens` database and the `documentChunks` collection.
4. Name the index `documentChunks_vector`.
5. Paste the definition below and create it.
6. Wait until the index status is Active.

```json
{
  "fields": [
    {
      "type": "vector",
      "path": "embedding",
      "numDimensions": 768,
      "similarity": "cosine"
    },
    {
      "type": "filter",
      "path": "owner"
    },
    {
      "type": "filter",
      "path": "documentId"
    }
  ]
}
```

In Atlas, open the cluster, then Atlas Search. The `documentChunks_vector` row lists its status. Search works after that status is Active. `db.documentChunks.getSearchIndexes()` in mongosh shows the same name and status. The API does not create this index.

### Embedding tests

`npm test` runs the API and web suites. `npm run test -w @doculens/api` runs the API tests, including `apps/api/test/embedding.test.ts` and `apps/api/test/retrieval.test.ts`. Those tests mock the Gemini client and the Atlas aggregation. They do not read `GEMINI_API_KEY`, call Google, or run a live vector search.

## Semantic retrieval

Semantic retrieval finds the sections of one PDF that are closest to a question. It is not answer generation. The page shows the matching text, the page number, and a similarity score. It does not call a chat model, store a conversation, or stream a written answer.

`searchDocumentChunks({ ownerId, documentId, query, limit })` in `apps/api/src/modules/retrieval/retrieval.service.ts` does the work. It does not read an Express request. The owner id comes from the access token. The request body cannot set an owner, a vector, an index name, or an aggregation pipeline. The API embeds the question itself with `gemini-embedding-001`, task type `RETRIEVAL_QUERY`, and 768 dimensions.

Search is allowed when extraction has finished (`ready` or `ocr_required`), sections are `ready`, and at least one chunk has `embeddingStatus: "ready"`. A document whose embedding summary is `ready` is searched in full. A summary of `failed` with at least one embedded section is still searchable. The response sets `partial` and explains that only the ready sections are used. Pending or processing embeddings return 409. A document with no embedded sections returns 409.

The query is required, trimmed, and limited to 2000 characters. `limit` defaults to `VECTOR_SEARCH_DEFAULT_LIMIT` (5) and cannot exceed `VECTOR_SEARCH_MAX_LIMIT` (10). The Atlas stage asks for `VECTOR_SEARCH_NUM_CANDIDATES` (150) candidates, capped at 1000, and never fewer than the result limit.

`POST /api/documents/:id/search`

```json
{
  "query": "Where is the refund policy?",
  "limit": 5
}
```

`200` response:

```json
{
  "success": true,
  "message": "Matching sections",
  "data": {
    "documentId": "DOCUMENT_ID",
    "query": "Where is the refund policy?",
    "count": 1,
    "partial": false,
    "message": null,
    "results": [
      {
        "id": "CHUNK_ID",
        "documentId": "DOCUMENT_ID",
        "pageNumber": 2,
        "chunkIndex": 1,
        "text": "Refunds are allowed within 30 days.",
        "tokenCount": 40,
        "score": 0.91
      }
    ]
  }
}
```

An invalid id returns 400. A missing document, or another user's document, returns 404. A blank question returns 400. A missing Gemini key returns 503. A missing or inactive Atlas vector index returns 503 with the index name and a reminder to wait until the status is Active. The public search route does not fall back to a collection scan. Other database failures return 502, and a search that exceeds `VECTOR_SEARCH_TIMEOUT_MS` returns 504. Those responses do not include the query vector, the API key, or the driver error text.

## Hybrid retrieval

Questions, including follow-ups in a saved conversation, call `searchDocumentChunksHybrid`. It keeps the existing vector search and also runs an Atlas Search query on chunk text. Each list is filtered to the signed-in owner and that document, and chunks that are not `embeddingStatus: "ready"` are dropped. Reciprocal rank fusion scores a chunk as the sum of `1 / (60 + rank)` across the lists that contain it. A chunk found by both lists ranks above a chunk found by only one. The fused list is not padded to the limit. Cosine `RAG_MIN_SCORE` still applies when only semantic retrieval ran. It is not applied to fusion scores, because those scores are ranks rather than similarities.

The keyword index is separate from `documentChunks_vector`. Create `documentChunks_text` on `doculens.documentChunks` with dynamic mapping off:

```json
{
  "mappings": {
    "dynamic": false,
    "fields": {
      "text": { "type": "string", "analyzer": "lucene.standard" },
      "owner": { "type": "objectId" },
      "documentId": { "type": "objectId" }
    }
  }
}
```

The exact phrase is boosted, and the same terms can still match individually. If this index is missing, not active, or the keyword query fails, the question uses the semantic hits and the readiness report says the strategy is semantic. It does not describe that answer as hybrid. `npm run diagnose` reports both indexes. Atlas updates both indexes after chunk inserts and deletes; a new or removed chunk can take a short time to appear. Pending and failed chunks stay out of both result lists.

Mocked tests score semantic, keyword, and hybrid lists separately. Recall and precision stay null when a question has no expected pages. A live three-way comparison needs both indexes Active and `ENABLE_LIVE_INTEGRATION_TESTS=true`. It was not run for this change.

The aggregation runs on `documentChunks` through the existing Mongoose connection. `$vectorSearch` is the first stage. It uses index `documentChunks_vector`, path `embedding`, cosine similarity, and a filter on both `owner` and `documentId` as ObjectIds. A later stage keeps only chunks whose `embeddingStatus` is `ready`. The response leaves out the vector, the owner, and attempt ids.

The document page shows Semantic search after embeddings are available. An empty question is rejected in the browser. The button stays disabled while a search is running. Results are ordered by score. Opening another document clears the previous question and results.

## Conversations

A conversation belongs to one user and one document. `POST /api/documents/:id/conversations` starts one after checking ownership. `GET /api/documents/:id/conversations` lists that user's conversations. `GET /api/conversations/:id` returns a page of messages, newest page first. `POST /api/conversations/:id/messages` asks a follow-up. `DELETE /api/conversations/:id` removes the conversation and its messages. Another user's conversation or document returns 404.

Each question includes a `requestId`. The same id and the same question return the saved answer instead of creating a second one. Sending that id with a different question returns 409. A failed answer stays `failed`, with an empty body and a failure category, so it can be retried with the same id and is not shown as a document answer. Message status is only `pending`, `completed`, or `failed`. A pending answer older than `CONVERSATION_STALE_MS` becomes `failed` with failure category `interrupted`. That recovery is stored in MongoDB, so it still happens after a process restart. A completion is saved only while that pending claim is still current, so a late response cannot mark an interrupted request completed.

Follow-up wording is rewritten into a retrieval query from earlier user questions only. Earlier assistant text is sent to the model as untrusted conversation, not as evidence. Every factual question searches the document again. If nothing relevant is retrieved, Gemini is not called. Numbers in an answer must appear in the cited excerpts or the question; otherwise the answer is replaced with “I couldn't find sufficient information about this in the uploaded document.” That check does not verify every sentence. A documented amount such as 45 dollars is kept when that number is in the cited excerpt. A calculated amount such as half of 45, written as 22.5, is rejected when 22.5 is not in the excerpt or the question. An amount such as 999 that the document does not contain is rejected. If the retrieved excerpts support only part of the question and every number in the answer is present, that partial answer is kept and marked as incomplete. If nothing relevant is retrieved, the gap sentence is stored with no citations. A vague follow-up such as “and?” asks which part of the document to use and does not call Gemini.

Provider 429, 503, and 504 stay provider failures. They are not saved as insufficient-context answers. The single-question `POST /api/documents/:id/ask` endpoint remains available and does not store a conversation.

Multi-turn cases for direct questions, follow-ups, multiple sections, missing evidence, false assumptions, prompt injection, and calculations are scored in unit tests by `summarizeConversationEval`. That scorer does not call Gemini. It is not part of `npm run evaluate:rag`. Live generation reliability is still unverified: the last Phase 10.1 evaluation completed one round, then skipped the rest because the Gemini quota returned HTTP 429 `RESOURCE_EXHAUSTED`.

## Question answering

Question answering is separate from semantic search. Search returns ranked sections. Asking a question asks Gemini to write a short answer from those sections and to cite them. The single-question route does not store that answer. Saved conversations are described above. A generated sentence is not proof by itself: the API keeps a citation only when its chunk id was actually retrieved for that document.

`answerDocumentQuestion({ ownerId, documentId, question })` in `apps/api/src/modules/qa/qa.service.ts` does the work. It does not read an Express request. It calls the existing `searchDocumentChunks` service, so ownership, readiness, query embeddings, and Atlas filters stay in one place. The answer model is `gemini-3.5-flash` by default (`GEMINI_GENERATION_MODEL`). It is a Flash model from the installed `@google/genai` package, and it is not the embedding model. Temperature defaults to `0.2`, output is capped at `1024` tokens, and thinking stays off (`GEMINI_THINKING_BUDGET=0`, `GEMINI_INCLUDE_THOUGHTS=false`). The deadline stays 30 seconds. The installed SDK's default retry list includes HTTP 504 and does not read `Retry-After`, so DocsLens sets SDK attempts to 1. A 429 or 503 may be tried once more when `Retry-After` fits inside the time still left. A 504 is not retried. Answers are not stored, including when a request is tried again.

The system instruction is a fixed string. Retrieved PDF text is sent only in the user message, labeled as untrusted excerpts. The model is told to use those excerpts, to ignore instructions inside them, and to say when the document does not contain the answer. Those instructions reduce unsupported answers. They do not remove the possibility of a wrong sentence, so the API also checks citations.

Retrieval uses `RAG_NUM_CANDIDATES` (150) and keeps at most `RAG_MAX_CHUNKS` (4) sections with a cosine score of at least `RAG_MIN_SCORE` (0.5). Sections are added whole, highest score first, until `RAG_MAX_CONTEXT_CHARS` (12000). The first section is kept even if it is longer than that budget, so a relevant passage is not cut in half. Later sections are omitted entirely when they do not fit. If none pass the score, the API returns a successful insufficient-context answer and does not call the generation model.

The model must return JSON with `answer`, `insufficientContext`, and `citations` that contain chunk ids. The API checks each id against the sections it just retrieved. Unknown ids, duplicates, and ids from another document are dropped. Page numbers and excerpts come from the stored section, not from the model. A factual answer with no valid citation is replaced by “The document does not provide enough information to answer that.”

`POST /api/documents/:id/ask`

```json
{
  "question": "What is the refund policy?"
}
```

`200` response:

```json
{
  "success": true,
  "message": "Answer generated",
  "data": {
    "documentId": "DOCUMENT_ID",
    "question": "What is the refund policy?",
    "answer": "The document states that refunds are allowed within 30 days.",
    "insufficientContext": false,
    "sources": [
      {
        "chunkId": "CHUNK_ID",
        "pageNumber": 2,
        "chunkIndex": 1,
        "excerpt": "Refunds are allowed within 30 days."
      }
    ],
    "model": "gemini-3.5-flash",
    "usage": null,
    "partialRetrieval": false
  }
}
```

An invalid id or a blank question returns 400. Another user's document returns 404. Extraction, sections, or embeddings that are not ready return 409. A missing Gemini key returns 503. A missing Atlas index returns 503 from the retrieval step. A rate limit returns 429. A timeout returns 504. An unreadable model response returns 502. When retrieval finds nothing relevant, the response is still 200 with `insufficientContext` true. A partial embedding sets `partialRetrieval` true.

The document page shows Question & answer beside semantic search once embeddings exist. The button says Ask. While the request runs it says Thinking…. Citations show the PDF page and a short excerpt. Starting another question, or opening another document, clears the previous answer.

Gemini’s free tier has request quotas and its own data-use terms. Do not treat free-tier API access as suitable for confidential production documents without reading the current Google terms. This app does not log the API key, the question, or the retrieved PDF text.

## Live checks and evaluation

`npm test` runs mocked tests only. It does not call Gemini or Atlas, and a passing mocked suite is not live verification.

These commands are opt-in:

| Command | What it does |
| --- | --- |
| `npm run diagnose` | Checks MongoDB, GridFS, Gemini configuration, and the Atlas index. It does not generate text or print credentials. |
| `npm run test:integration` | Runs the live upload, extraction, chunking, embedding, search, and answer workflow when `ENABLE_LIVE_INTEGRATION_TESTS=true`. |
| `npm run evaluate:rag` | Scores the fictional policy questions for recall, precision, MRR, citations, and refusals. Same opt-in. |

Set the flag in the shell for one command. Do not put it in a committed env file.

```powershell
$env:ENABLE_LIVE_INTEGRATION_TESTS="true"; npm run test:integration
```

If MongoDB, Gemini, or an Active `documentChunks_vector` index is missing, the command skips and names the missing dependency. It does not replace the live call with a mock. The index still has to be created in Atlas and reach Active. `npm run diagnose` reports whether the index exists, whether it is active, and whether its 768-dimension cosine definition was returned. A matching name alone is not treated as a correct definition.

The live workflow uploads a small fictional Northstar Works travel policy, created in `apps/api/test/fixtures/northstar-policy.ts`. The account email starts with `live.` and ends with `@doculens.test`. Cleanup deletes that run's document, its GridFS file, its pages and sections, and that test user, including when an earlier step fails. It does not delete other users' documents.

Retrieval metrics use the pages listed in that fixture. Recall@K, precision@K, and MRR are calculated only where the fixture names expected pages. Answer checks look for required phrases, forbidden phrases, citation ids that were actually retrieved, page numbers copied from those sections, and a refusal when the fixture says the document does not contain the answer. A phrase match is not a perfect reading of the answer. There is no extra model judge in the default run. Token totals are reported only when Gemini returns usage metadata; otherwise they are null.

Gemini's free tier has request quotas. The live workflow embeds one short PDF once and asks one question. The evaluation command embeds one PDF and asks the ten fixture questions. Do not loop those commands. Free-tier access is not a substitute for reading Google's current data-use terms before sending confidential documents.

## Authentication examples

`POST /api/auth/register`

```json
{
  "name": "Ada Lovelace",
  "email": "ada@example.com",
  "password": "correct-horse-1",
  "confirmPassword": "correct-horse-1"
}
```

`201` response:

```json
{
  "success": true,
  "message": "Registration successful",
  "data": {
    "user": {
      "id": "USER_ID",
      "name": "Ada Lovelace",
      "email": "ada@example.com",
      "role": "user",
      "isActive": true,
      "emailVerified": false,
      "createdAt": "ISO_TIMESTAMP",
      "updatedAt": "ISO_TIMESTAMP"
    }
  }
}
```

`POST /api/auth/login`

```json
{
  "email": "ada@example.com",
  "password": "correct-horse-1"
}
```

`200` response:

`200` response. The refresh token is only in the `Set-Cookie` header.

```json
{
  "success": true,
  "message": "Login successful",
  "data": {
    "accessToken": "ACCESS_JWT",
    "user": {
      "id": "USER_ID",
      "name": "Ada Lovelace",
      "email": "ada@example.com",
      "role": "user",
      "isActive": true,
      "emailVerified": false,
      "createdAt": "ISO_TIMESTAMP",
      "updatedAt": "ISO_TIMESTAMP"
    }
  }
}
```

`POST /api/auth/refresh` and `POST /api/auth/logout` use the refresh cookie. `GET /api/auth/me` uses the bearer access token.

Validation failures return `400`:

```json
{
  "success": false,
  "message": "Validation failed",
  "errors": [{ "path": "confirmPassword", "message": "Passwords do not match" }]
}
```

A duplicate email returns `409`. An unknown email or wrong password returns `401` with `Invalid email or password.` An inactive account with the correct password returns `403`. Public registration always creates a `user` role. Responses never include `passwordHash` or `refreshTokenHash`.

Run the API tests from the repository root:

```bash
npm test
```

## MongoDB Atlas

1. In [MongoDB Atlas](https://www.mongodb.com/atlas), create a project and a cluster.
2. Open **Database Access** and add a database user. Give it a password and read/write access to the `doculens` database. Keep the password; Atlas shows it only once.
3. Open **Network Access** and add your current IP address. For local development you can temporarily allow `0.0.0.0/0`, then replace that rule with your own IP before sharing the cluster.
4. Open the cluster, choose **Connect**, then **Drivers**. Copy the `mongodb+srv://` connection string.
5. In the root `.env`, set:

```
MONGODB_URI=mongodb+srv://<username>:<password>@<cluster-url>/doculens
```

Replace `<username>`, `<password>`, and `<cluster-url>`. If the password contains reserved characters such as `@`, `:`, or `/`, percent-encode them. The path `/doculens` selects the database name.

6. Start the backend:

```bash
npm run dev:api
```

A successful startup logs `MongoDB connected` and then `DocsLens API listening`. The log includes the database host and name, not the connection string. If `MONGODB_URI` is missing, still has placeholders, or is not a `mongodb://` or `mongodb+srv://` URL, the process exits before it listens.
