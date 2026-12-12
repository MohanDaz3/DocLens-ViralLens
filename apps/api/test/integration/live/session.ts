import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import mongoose, { Types } from "mongoose";
import { createApp } from "../../../src/app";
import { connectToDatabase, disconnectFromDatabase } from "../../../src/config/database";
import { env } from "../../../src/config/env";
import { DocumentChunkModel } from "../../../src/models/document-chunk.model";
import { UserModel } from "../../../src/models/user.model";
import { northstarPdf } from "../../fixtures/northstar-policy";

const LIVE_EMAIL = /^live\.[a-f0-9]+@doculens\.test$/;

export type LiveAccount = {
  email: string;
  token: string;
  ownerId: string;
};

export type LiveClient = {
  baseUrl: string;
  account: LiveAccount;
  documentId: string | null;
  registerOther: () => Promise<LiveAccount>;
  close: () => Promise<void>;
};

export async function openLiveClient(): Promise<LiveClient> {
  await connectToDatabase();
  const app = createApp();
  const server = createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The live test server did not start.");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const emails: string[] = [];
  let account: LiveAccount;
  try {
    account = await registerAccount(baseUrl);
  } catch (error: unknown) {
    server.closeAllConnections();
    server.close();
    await disconnectFromDatabase();
    throw error;
  }
  emails.push(account.email);
  const client: LiveClient = {
    baseUrl,
    account,
    documentId: null,
    registerOther: async () => {
      const other = await registerAccount(baseUrl);
      emails.push(other.email);
      return other;
    },
    close: () => closeClient(server, baseUrl, () => client, emails),
  };
  return client;
}

export async function uploadNorthstar(client: LiveClient): Promise<string> {
  const runId = randomBytes(3).toString("hex");
  const form = new FormData();
  const pdf = northstarPdf();
  form.append("file", new Blob([Uint8Array.from(pdf)], { type: "application/pdf" }), `northstar-${runId}.pdf`);
  const response = await fetch(`${client.baseUrl}/api/documents`, {
    method: "POST",
    headers: { Authorization: `Bearer ${client.account.token}` },
    body: form,
  });
  const body = await response.json();
  if (response.status !== 201) throw new Error(`Upload failed with status ${response.status}.`);
  const documentId = readString(body, "data", "document", "id");
  if (!documentId) throw new Error("Upload did not return a document id.");
  client.documentId = documentId;
  return documentId;
}

export async function api(
  baseUrl: string,
  path: string,
  token: string | null,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function registerAccount(baseUrl: string): Promise<LiveAccount> {
  const email = `live.${randomBytes(4).toString("hex")}@doculens.test`;
  const password = `Live${randomBytes(9).toString("base64url")}9`;
  const registered = await api(baseUrl, "/api/auth/register", null, {
    name: "Live Reader",
    email,
    password,
    confirmPassword: password,
  });
  if (registered.status !== 201) throw new Error(`Registration failed with status ${registered.status}.`);
  const loggedIn = await api(baseUrl, "/api/auth/login", null, { email, password });
  const token = readString(loggedIn.body, "data", "accessToken");
  const ownerId = readString(loggedIn.body, "data", "user", "id");
  if (loggedIn.status !== 200 || !token || !ownerId) throw new Error(`Login failed with status ${loggedIn.status}.`);
  return { email, token, ownerId };
}

async function closeClient(server: Server, baseUrl: string, client: () => LiveClient, emails: string[]): Promise<void> {
  const current = client();
  try {
    if (current.documentId) {
      const removed = await api(baseUrl, `/api/documents/${current.documentId}`, current.account.token, undefined, "DELETE");
      if (removed.status !== 200 && removed.status !== 404) {
        throw new Error(`Cleanup failed with status ${removed.status}.`);
      }
      const remaining = await DocumentChunkModel.countDocuments({
        documentId: new Types.ObjectId(current.documentId),
        owner: new Types.ObjectId(current.account.ownerId),
      });
      if (remaining !== 0) throw new Error("Test sections were not deleted.");
    }
    for (const email of emails) {
      if (LIVE_EMAIL.test(email)) await UserModel.deleteOne({ email });
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    await disconnectFromDatabase();
  }
}

const INDEX_WAIT_MS = 20_000;
const INDEX_POLL_MS = 1_000;

// New embeddings are stored immediately. Atlas Vector Search lists them only after the index catches up.
export async function waitForIndexedEmbeddings(documentId: string, ownerId: string): Promise<number> {
  const ids = {
    documentId: new Types.ObjectId(documentId),
    owner: new Types.ObjectId(ownerId),
  };
  const sample = await mongoose.connection.collection("documentChunks").findOne(
    { ...ids, embeddingStatus: "ready" },
    { projection: { embedding: 1 } },
  );
  const vector = sample?.embedding;
  if (!Array.isArray(vector) || vector.length !== 768 || vector.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
    throw new Error("Stored embeddings were not ready to search.");
  }
  const started = Date.now();
  while (Date.now() - started <= INDEX_WAIT_MS) {
    const rows = await mongoose.connection.collection("documentChunks").aggregate([
      {
        $vectorSearch: {
          index: env.VECTOR_SEARCH_INDEX,
          path: "embedding",
          queryVector: vector,
          numCandidates: 150,
          limit: 4,
          filter: ids,
        },
      },
      { $project: { _id: 1 } },
    ], { maxTimeMS: 10_000 }).toArray();
    if (rows.length > 0) return Date.now() - started;
    await new Promise((resolve) => {
      setTimeout(resolve, INDEX_POLL_MS);
    });
  }
  throw new Error("Atlas had not indexed the new embeddings within 20 seconds.");
}

function readString(value: unknown, ...path: string[]): string | null {
  let current = value;
  for (const key of path) {
    if (!current || typeof current !== "object" || !(key in current)) return null;
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === "string" && current.length > 0 ? current : null;
}
