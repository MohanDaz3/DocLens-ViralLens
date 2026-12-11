import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import express from "express";
import {
  listen,
  shutdownServer,
  startServer,
  type ServerDependencies,
} from "../src/server";

function dependencies(
  overrides: Partial<ServerDependencies> = {},
): ServerDependencies & { events: string[] } {
  const events: string[] = [];
  return {
    events,
    connect: async () => {
      events.push("connect");
    },
    createApplication: () => {
      events.push("app");
      return express();
    },
    port: 0,
    closeDatabase: async () => {
      events.push("close-db");
    },
    exit: () => {
      events.push("exit");
    },
    onSignal: () => undefined,
    ...overrides,
  };
}

describe("API startup lifecycle", { concurrency: 1 }, () => {
  it("starts the HTTP server only after the database connects", async () => {
    const deps = dependencies();
    const server = await startServer(deps);

    assert.ok(server);
    assert.deepEqual(deps.events, ["connect", "app"]);
    assert.equal(server.listening, true);
    const address = server.address() as AddressInfo | null;
    assert.equal(typeof address?.port, "number");
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  it("does not listen when the database connection fails", async () => {
    let exitCode: number | undefined;
    const deps = dependencies({
      connect: async () => {
        throw new Error("Failed to connect to MongoDB: [redacted]");
      },
      exit: (code) => {
        exitCode = code;
      },
    });

    const server = await startServer(deps);

    assert.equal(server, undefined);
    assert.equal(exitCode, 1);
    assert.deepEqual(deps.events, []);
  });

  it("closes the HTTP server and the database during shutdown", async () => {
    const app = express();
    const server = await listen(app, 0);
    let closedDatabase = false;
    let exitCode: number | undefined;

    await shutdownServer(server, "SIGTERM", {
      closeDatabase: async () => {
        closedDatabase = true;
      },
      exit: (code) => {
        exitCode = code;
      },
    });

    assert.equal(server.listening, false);
    assert.equal(closedDatabase, true);
    assert.equal(exitCode, 0);
  });

  it("invokes shutdown when SIGTERM is received", async () => {
    let signalHandler: (() => void) | undefined;
    let closedDatabase = false;
    let exitCode: number | undefined;
    const deps = dependencies({
      closeDatabase: async () => {
        closedDatabase = true;
      },
      exit: (code) => {
        exitCode = code;
      },
      onSignal: (signal, handler) => {
        if (signal === "SIGTERM") {
          signalHandler = handler;
        }
      },
    });

    const server = await startServer(deps);
    assert.ok(server);
    assert.equal(typeof signalHandler, "function");
    signalHandler?.();

    await new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (exitCode !== undefined) {
          clearInterval(timer);
          resolve();
          return;
        }
        if (Date.now() - started > 2000) {
          clearInterval(timer);
          reject(new Error("shutdown did not finish"));
        }
      }, 10);
    });

    assert.equal(server.listening, false);
    assert.equal(closedDatabase, true);
    assert.equal(exitCode, 0);
  });
});
