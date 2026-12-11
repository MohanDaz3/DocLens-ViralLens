# Architecture

DocuLens is an npm workspaces monorepo. The web app and API are separate packages and talk over HTTP.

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
- Authentication, uploads, and model calls are not implemented yet.

## API layout

```
src/
  config/        environment parsing and MongoDB connection
  controllers/   request handlers
  middleware/    cross-cutting HTTP behavior
  models/        persistence models (empty for now)
  routes/        route registration
  services/      business logic (empty for now)
  utils/         small shared helpers
  app.ts         Express application
  server.ts      process entrypoint
```
