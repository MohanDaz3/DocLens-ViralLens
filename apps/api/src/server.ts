import type { Server } from "node:http";
import path from "node:path";
import type { Express } from "express";
import { createApp } from "./app";
import { authConfig } from "./config/auth";
import { connectToDatabase, disconnectFromDatabase } from "./config/database";
import { env } from "./config/env";
import { logger } from "./utils/logger";

const SHUTDOWN_TIMEOUT_MS = 10_000;

export type ServerDependencies = {
  connect: () => Promise<void>;
  createApplication: () => Express;
  port: number;
  closeDatabase: () => Promise<void>;
  exit: (code: number) => void;
  onSignal: (signal: NodeJS.Signals, handler: () => void) => void;
};

function reasonFrom(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

export function createServerDependencies(): ServerDependencies {
  return {
    connect: () => connectToDatabase(),
    createApplication: () => createApp(),
    port: env.PORT,
    closeDatabase: () => disconnectFromDatabase(),
    exit: (code) => {
      process.exit(code);
    },
    onSignal: (signal, handler) => {
      process.on(signal, handler);
    },
  };
}

export function listen(app: Express, port: number): Promise<Server> {
  const server = app.listen(port);

  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve(server);
    };

    server.once("error", onError);
    server.once("listening", onListening);
  });
}

export async function shutdownServer(
  server: Server,
  signal: NodeJS.Signals,
  deps: Pick<ServerDependencies, "closeDatabase" | "exit">,
): Promise<void> {
  logger.info({ signal }, "Shutting down API");

  const timer = setTimeout(() => {
    logger.error("Forced shutdown after timeout");
    deps.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  timer.unref();

  try {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
    await deps.closeDatabase();
    clearTimeout(timer);
    logger.info("API shutdown complete");
    deps.exit(0);
  } catch (error: unknown) {
    clearTimeout(timer);
    logger.error({ reason: reasonFrom(error) }, "Error during shutdown");
    deps.exit(1);
  }
}

export async function startServer(
  deps: ServerDependencies = createServerDependencies(),
): Promise<Server | undefined> {
  try {
    await deps.connect();
  } catch (error: unknown) {
    logger.error(
      { reason: reasonFrom(error) },
      "API startup failed. HTTP server was not started.",
    );
    deps.exit(1);
    return undefined;
  }

  const app = deps.createApplication();

  let server: Server;
  try {
    server = await listen(app, deps.port);
  } catch (error: unknown) {
    logger.error({ reason: reasonFrom(error) }, "HTTP server failed to start");
    try {
      await deps.closeDatabase();
    } catch (closeError: unknown) {
      logger.error(
        { reason: reasonFrom(closeError) },
        "Failed to close MongoDB after the HTTP server failed to start",
      );
    }
    deps.exit(1);
    return undefined;
  }

  logger.info(
    {
      port: deps.port,
      env: env.NODE_ENV,
      accessTokenTtl: authConfig.accessExpiresIn,
    },
    "DocsLens API listening",
  );

  let shuttingDown = false;
  const handleSignal = (signal: NodeJS.Signals) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    void shutdownServer(server, signal, deps).catch((error: unknown) => {
      logger.error({ reason: reasonFrom(error) }, "Unhandled shutdown error");
      deps.exit(1);
    });
  };

  deps.onSignal("SIGINT", () => {
    handleSignal("SIGINT");
  });
  deps.onSignal("SIGTERM", () => {
    handleSignal("SIGTERM");
  });

  return server;
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  const fileName = path.basename(entry);
  return fileName === "server.ts" || fileName === "server.js";
}

if (isDirectExecution()) {
  void startServer().catch((error: unknown) => {
    logger.error({ reason: reasonFrom(error) }, "Unhandled API startup error");
    process.exit(1);
  });
}
