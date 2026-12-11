import mongoose from "mongoose";
import { env } from "./env";
import { logger } from "../utils/logger";

const CONNECTED = 1;

export type DatabaseStatus = "connected" | "disconnected";

export type DatabaseClient = {
  connect: (uri: string) => Promise<unknown>;
  disconnect: () => Promise<unknown>;
  connection: {
    readyState: number;
    host: string;
    name: string;
  };
};

type DatabaseLogger = {
  info: (details: Record<string, string>, message: string) => void;
  error: (details: Record<string, string>, message: string) => void;
};

const defaultClient: DatabaseClient = {
  connect: (uri) =>
    mongoose.connect(uri, {
      serverSelectionTimeoutMS: 10_000,
    }),
  disconnect: () => mongoose.disconnect(),
  get connection() {
    return mongoose.connection;
  },
};

const defaultLogger: DatabaseLogger = {
  info: (details, message) => {
    logger.info(details, message);
  },
  error: (details, message) => {
    logger.error(details, message);
  },
};

let connectionPromise: Promise<void> | null = null;

export function databaseStatusFromReadyState(readyState: number): DatabaseStatus {
  return readyState === CONNECTED ? "connected" : "disconnected";
}

export function getDatabaseStatus(
  client: DatabaseClient = defaultClient,
): DatabaseStatus {
  return databaseStatusFromReadyState(client.connection.readyState);
}

export function redactConnectionDetails(message: string, uri: string): string {
  const withoutExactUri = uri.length > 0 ? message.split(uri).join("[redacted]") : message;
  return withoutExactUri.replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "[redacted]");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown database error";
}

export async function connectToDatabase(
  client: DatabaseClient = defaultClient,
  log: DatabaseLogger = defaultLogger,
): Promise<void> {
  if (client.connection.readyState === CONNECTED) {
    return;
  }

  if (connectionPromise) {
    return connectionPromise;
  }

  const uri = env.MONGODB_URI;

  connectionPromise = (async () => {
    try {
      await client.connect(uri);
      log.info(
        {
          host: client.connection.host,
          name: client.connection.name,
        },
        "MongoDB connected",
      );
    } catch (error: unknown) {
      const reason = redactConnectionDetails(errorMessage(error), uri);
      log.error({ reason }, "MongoDB connection failed");
      throw new Error(`Failed to connect to MongoDB: ${reason}`);
    } finally {
      connectionPromise = null;
    }
  })();

  return connectionPromise;
}

export async function disconnectFromDatabase(
  client: DatabaseClient = defaultClient,
  log: DatabaseLogger = defaultLogger,
): Promise<void> {
  try {
    if (client.connection.readyState !== 0) {
      await client.disconnect();
      log.info({}, "MongoDB connection closed");
    }
  } finally {
    connectionPromise = null;
  }
}
