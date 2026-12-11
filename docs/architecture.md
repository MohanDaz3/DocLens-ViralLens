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
- Question answering and vector retrieval are not implemented yet. The API does not create an Atlas Vector Search index. Create `documentChunks_vector` manually on the `documentChunks` collection with this definition. A normal MongoDB index is not a substitute.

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

In Atlas, open the cluster, choose Atlas Search, create a Vector Search index with the JSON editor, select database `doculens` and collection `documentChunks`, and paste the definition. Wait until the index is Active. The README describes the embedding lifecycle, free-tier pacing, and how to run the mocked tests.

## API layout

```
src/
  config/        environment parsing and MongoDB connection
  controllers/   request handlers
  middleware/    cross-cutting HTTP behavior
  models/        Mongoose models
  modules/auth/       registration, login, refresh, and logout
  modules/documents/  PDF upload, GridFS metadata, page text, chunking, and embedding jobs
  services/embeddings/ Gemini embedding provider, validation, batching, and retries
  storage/            document storage providers
  routes/        route registration
  utils/         small shared helpers
  app.ts         Express application
  server.ts      process entrypoint
```
