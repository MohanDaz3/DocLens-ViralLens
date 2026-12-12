# Architecture

DocsLens is an npm workspaces monorepo. The web app and API are separate packages and talk over HTTP.

```
apps/web   Next.js App Router client
apps/api   Express API
docs       Project notes
```

## Request flow

1. The browser loads the Next.js app on port 3000.
2. The app calls the API at `NEXT_PUBLIC_API_URL` (default `http://localhost:4000`).
3. The API validates environment variables, connects to MongoDB, and only then starts listening.
4. Express applies Helmet, CORS, request logging, and JSON parsing, then routes the request.
5. `GET /api/health` reports the live Mongoose connection state.
6. Unknown routes return a JSON 404. Thrown errors pass through the centralized error handler.

## Boundaries

- UI and routing stay in `apps/web`.
- HTTP, validation, and future persistence stay in `apps/api`.
- Shared packages are not introduced until both apps need the same code.
- MongoDB connects through `apps/api/src/config/database.ts` before the HTTP server listens.
- Registration and login live in `apps/api/src/modules/auth`. Login issues a short-lived access token and an HttpOnly refresh cookie. `/api/auth/me` requires the access token.
- Authenticated PDF upload lives in `apps/api/src/modules/documents`. PDF bytes are stored in the MongoDB GridFS bucket `pdfFiles` on the existing Mongoose connection. Document metadata stays in the `documents` collection. Extracted page text stays in the `documentPages` collection. Page text is split into `documentChunks`. Gemini embeddings for those sections are generated separately and stored on the hidden `embedding` field.
- Semantic retrieval lives in `apps/api/src/modules/retrieval`. `POST /api/documents/:id/search` embeds the question with Gemini task type `RETRIEVAL_QUERY` and runs an Atlas `$vectorSearch` on `documentChunks`. The owner id comes from the access token. The stage filters on `owner` and `documentId`. The response is ranked section text. The API does not create an Atlas Vector Search index. Create `documentChunks_vector` manually on the `documentChunks` collection with this definition. A normal MongoDB index is not a substitute. If the index is missing or not Active, search returns an error and does not fall back to text search.
- Question retrieval can also run Atlas Search keyword lookup on `documentChunks_text` and merge it with the vector results using reciprocal rank fusion, `1 / (k + rank)` with `k` defaulting to 60. The public search route stays semantic. Ask and conversation questions use the hybrid result when that keyword index is active. If it is missing, those questions use semantic retrieval and diagnostics say hybrid search did not run. Rechunking and deletion remove chunk documents, and both Atlas indexes update from that collection.
- Question answering lives in `apps/api/src/modules/qa`. `POST /api/documents/:id/ask` reuses `searchDocumentChunks`, then asks `gemini-3.5-flash` to answer from those sections only. The system instruction and the PDF excerpts are separate. Citations are kept only when the chunk id was retrieved for that document. The single-question ask route does not store an answer. Saved conversations live in `conversations` and `conversationMessages`. A follow-up searches the document again. Assistant messages are not evidence. Generation retries still happen before a conversation answer is saved, and a provider failure is stored as a failed message with an empty body. A stale pending answer is also stored as failed, with failure category `interrupted`, and a later completion cannot overwrite that claim. SDK retries stay at one attempt. A 429 or 503 can be repeated once inside the 30-second deadline when `Retry-After` leaves enough time. A 504 is not repeated.
- Local diagnostics live in `apps/api/src/diagnostics`. `npm run diagnose` reports MongoDB, GridFS, Gemini configuration, the vector index, the keyword index, and whether hybrid retrieval is active. It does not print credentials or call the generation model. Live workflow and RAG evaluation commands are separate from `npm test` and run only when `ENABLE_LIVE_INTEGRATION_TESTS=true`.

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

In Atlas, open the cluster, choose Atlas Search, create a Vector Search index with the JSON editor, select database `doculens` and collection `documentChunks`, and paste the definition. Wait until the index status is Active. Confirm it in the Atlas Search list or with `db.documentChunks.getSearchIndexes()`. `owner` and `documentId` are ObjectIds, and the search filter uses that BSON type. The README describes the search endpoint, readiness rules, missing-index response, free-tier pacing, and how to run the mocked tests.

## API layout

```
src/
  config/        environment parsing and MongoDB connection
  controllers/   request handlers
  middleware/    cross-cutting HTTP behavior
  models/        Mongoose models
  modules/auth/       registration, login, refresh, and logout
  modules/documents/  PDF upload, GridFS metadata, page text, chunking, and embedding jobs
  modules/retrieval/  query embeddings and Atlas vector search
  modules/qa/         grounded answers and citation checks
  diagnostics/        local readiness checks
  evaluation/         retrieval and answer metrics
  services/embeddings/ Gemini embedding provider, validation, batching, and retries
  services/generation/ Gemini answer provider
  services/gemini/     shared Gemini client constructor
  storage/            document storage providers
  routes/        route registration
  utils/         small shared helpers
  app.ts         Express application
  server.ts      process entrypoint
```

## Durable document processing

Upload creates one `ProcessingJob` in MongoDB. The browser reads `GET /api/documents/processing-jobs` and does not advance stages. `npm run dev` starts three processes: the Next.js app, the Express API, and `npm run jobs:work -w @doculens/api`. The worker claims one due job and runs one existing pipeline stage per tick. Closing the browser does not stop that process.

Local worker settings in `apps/api/.env`:

- `PROCESSING_JOB_LEASE_MS` defaults to `600000` (10 minutes). Allowed range is 30 seconds to 15 minutes.
- `PROCESSING_JOB_MAX_ATTEMPTS` defaults to `3`.
- `PROCESSING_WORKER_SECRET` can stay empty locally. `jobs:work` does not use it.

There is no hosted scheduler in this repository, and no deployment URL is configured. Hosted processing does not run until all of the following exist and a live tick has been observed:

- The Express API is deployed and reachable at its own origin. This repo does not publish that origin.
- `PROCESSING_WORKER_SECRET` is set on that API to a long random value. If it is empty, `POST /api/internal/processing/tick` returns 503.
- An external scheduler or a separate worker process calls that route. The request header is `Authorization: Bearer <PROCESSING_WORKER_SECRET>`. A missing or wrong secret returns 401. The comparison does not log the secret.
- Call the route about every 15–30 seconds. Each call runs at most one stage, so a new document needs several calls. The scheduler timeout must be long enough for one stage and shorter than the 10-minute lease. A 2-minute timeout fits an embedding batch without letting a dead call hold the job for the full lease.
- Watch API logs for `job_created`, `job_claimed`, `job_completed`, `job_failed`, `job_stale`, and `jobs_recovered`. Alert on `job_failed` and repeated `jobs_recovered`. Logs do not include page text or the secret.
- A failed tick stays leased until the lease expires, then the next tick requeues it when attempts remain. The scheduler should retry HTTP 5xx. Do not point two schedulers at the same database unless both use this lease.

`jobs:work` is the local worker. It is not a substitute for the hosted scheduler, and a hosted scheduler is not a substitute for `jobs:work` unless it is actually calling the tick route.
