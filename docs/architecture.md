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
  server.ts      local process entrypoint
  vercel.ts      Vercel function entrypoint
```

## Durable document processing

Upload creates one `ProcessingJob` in MongoDB. Locally, `npm run dev` starts three processes: the Next.js app, the Express API, and `npm run jobs:work -w @doculens/api`. The worker claims one due job and runs one existing pipeline stage per tick. Closing the browser does not stop that local worker.

Local worker settings in `apps/api/.env`:

- `PROCESSING_JOB_LEASE_MS` defaults to `600000` (10 minutes). Allowed range is 30 seconds to 15 minutes.
- `PROCESSING_JOB_MAX_ATTEMPTS` defaults to `3`.
- `PROCESSING_WORKER_SECRET` can stay empty. `jobs:work` does not use it.

The Vercel demo does not use a worker, cron, or external scheduler. Deploy the API as a second Vercel project with root directory `apps/api`. `api/[[...all]].ts` exports the same Express app and does not call `app.listen()`. `src/server.ts` remains the local `node dist/server.js` entry. MongoDB connections are reused across warm invocations and are not closed at the end of a request.

While the library page is open, `GET /api/documents/processing-jobs` runs one pipeline stage and then returns the jobs. Closing the browser stops that progress. A new document needs several open-page polls. On Vercel the unset lease default is 90 seconds, shorter than the local 10 minutes, so a function that hits the 60-second limit can be recovered by a later poll. `POST /api/internal/processing/tick` stays unused on this demo.

Frontend project `https://doc-lens-viral-lens.vercel.app`:

- `NEXT_PUBLIC_API_URL=https://doc-lens-viral-lens.vercel.app`
- `DOCULENS_API_ORIGIN` is the API project origin, with no trailing slash. Next.js proxies `/api` to it, so the refresh cookie stays on the frontend host.

API project:

- `WEB_ORIGIN=https://doc-lens-viral-lens.vercel.app`
- `MONGODB_URI`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, and `GEMINI_API_KEY` are set in the project, not in git.
- Leave `COOKIE_SAME_SITE` unset. On Vercel the refresh cookie is `SameSite=None` and `Secure`.
- Uploads are capped at 4 MB because the platform request limit is 4.5 MB. Local uploads stay at 20 MB.

This repository does not publish the API origin. Redeploy the frontend after those variables are set.
