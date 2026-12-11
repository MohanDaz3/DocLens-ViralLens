# DocuLens

DocuLens is an AI-powered document intelligence platform. Upload your documents, ask questions in plain language, and get accurate answers backed by your sources.

This repository is the initial monorepo foundation: a Next.js frontend and an Express API. Authentication, document upload, retrieval, and model integration are not implemented yet.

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
  "message": "DocuLens API is running",
  "database": { "status": "connected" },
  "timestamp": "ISO_TIMESTAMP"
}
```

The API listens only after MongoDB connects. If that connection drops later, the same route returns HTTP 503 with `"database": { "status": "disconnected" }`. `SIGINT` and `SIGTERM` close the HTTP server and the MongoDB connection.

## Environment setup

Copy the root `.env.example` to `.env`. The API reads that file on startup and validates it with Zod.

| Variable | Used now | Purpose |
| --- | --- | --- |
| `PORT` | Yes | API port. Defaults to `4000`. |
| `NODE_ENV` | Yes | `development`, `test`, or `production`. |
| `WEB_ORIGIN` | Yes | Browser origin allowed by CORS. |
| `MONGODB_URI` | Yes | MongoDB Atlas connection string. Required at startup. |
| `JWT_ACCESS_SECRET` | No | Reserved for access tokens. |
| `JWT_REFRESH_SECRET` | No | Reserved for refresh tokens. |
| `OPENAI_API_KEY` | No | Reserved for model access. |
| `OPENAI_EMBEDDING_MODEL` | No | Reserved embedding model name. |
| `OPENAI_CHAT_MODEL` | No | Reserved chat model name. |
| `STORAGE_DRIVER` | No | `local` or `s3`. |
| `STORAGE_LOCAL_PATH` | No | Directory for local file storage. |
| `STORAGE_BUCKET` | No | Object storage bucket. |
| `STORAGE_REGION` | No | Object storage region. |

The web app reads `NEXT_PUBLIC_API_URL` from `apps/web/.env.local`.

`PORT`, `NODE_ENV`, and `WEB_ORIGIN` have defaults. `MONGODB_URI` does not. Variables that are not used yet may be left empty.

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

A successful startup logs `MongoDB connected` and then `DocuLens API listening`. The log includes the database host and name, not the connection string. If `MONGODB_URI` is missing, still has placeholders, or is not a `mongodb://` or `mongodb+srv://` URL, the process exits before it listens.
