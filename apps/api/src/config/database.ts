import mongoose from "mongoose";
import {
  classifyDatabaseConnectionError,
  DatabaseConnectionError,
  redactConnectionDetails,
} from "./database-error";
import { env } from "./env";
import { logger } from "../utils/logger";

export { DatabaseConnectionError, classifyDatabaseConnectionError, redactConnectionDetails };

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
      const failure = classifyDatabaseConnectionError(error, uri);
      log.error(
        {
          reason: redactConnectionDetails(errorMessage(error), uri),
          category: failure.category,
          errorName: failure.name ?? "",
          errorCode: failure.code ?? "",
        },
        "MongoDB connection failed",
      );
      throw new DatabaseConnectionError(failure);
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
