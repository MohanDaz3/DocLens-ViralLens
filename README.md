# DocsLens

DocsLens is an AI-powered document intelligence platform. Upload a PDF, read the extracted pages, prepare sections, and generate embeddings for a later question-answering step.

Authentication, PDF upload, GridFS storage, text extraction, section chunking, and Gemini embeddings are implemented. Vector retrieval and question answering are not.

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

Question answering and vector retrieval are not part of this step.

### Atlas Vector Search

The application does not create the vector index. A normal MongoDB index is not a vector search index. Create it in the Atlas UI:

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

Retrieval can use that index in a later milestone. Embedding generation works before the index exists.

### Embedding tests

`npm test` runs the API and web suites. `npm run test -w @doculens/api` runs the API tests, including `apps/api/test/embedding.test.ts`. Those tests mock the Gemini client. They do not read `GEMINI_API_KEY` and they do not call Google.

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
