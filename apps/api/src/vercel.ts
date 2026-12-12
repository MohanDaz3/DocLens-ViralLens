import type { IncomingMessage, ServerResponse } from "node:http";
import { createApp } from "./app";
import { connectToDatabase } from "./config/database";
import { logger } from "./utils/logger";

const app = createApp();

export function prepareServerlessRequest(req: IncomingMessage): void {
  const url = req.url ?? "/";
  const queryAt = url.indexOf("?");
  const path = queryAt === -1 ? url : url.slice(0, queryAt);
  const query = queryAt === -1 ? "" : url.slice(queryAt);
  if (path === "/api" || path.startsWith("/api/")) return;
  const suffix = path.startsWith("/") ? path : `/${path}`;
  req.url = `/api${suffix}${query}`;
}

function sendUnavailable(res: ServerResponse): void {
  if (res.headersSent) return;
  res.statusCode = 503;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ success: false, message: "The database is unavailable." }));
}

type RequestListener = (req: IncomingMessage, res: ServerResponse) => void;

export function createVercelHandler(options?: {
  connect?: () => Promise<unknown>;
  app?: RequestListener;
}): RequestListener {
  const connect = options?.connect ?? connectToDatabase;
  const handle = options?.app ?? (app as RequestListener);
  return function vercelHandler(req, res) {
    prepareServerlessRequest(req);
    void connect()
      .then(() => {
        handle(req, res);
      })
      .catch((error: unknown) => {
        logger.error({ reason: error instanceof Error ? error.name : "Error" }, "MongoDB connection failed");
        sendUnavailable(res);
      });
  };
}

export const vercelHandler = createVercelHandler();
