import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, it } from "node:test";
import { vercelUploadBytes } from "../src/config/serverless";
import { createVercelHandler, prepareServerlessRequest } from "../src/vercel";

function request(url: string): IncomingMessage {
  return { url } as IncomingMessage;
}

function response(): ServerResponse & { body: string } {
  const res = {
    headersSent: false,
    statusCode: 0,
    body: "",
    setHeader() {
      return this;
    },
    end(payload?: string) {
      this.body = payload ?? "";
      this.headersSent = true;
      return this;
    },
  };
  return res as unknown as ServerResponse & { body: string };
}

describe("Vercel request adapter", () => {
  it("keeps an /api path and prefixes a bare path", () => {
    const health = request("/api/health?ready=1");
    prepareServerlessRequest(health);
    assert.equal(health.url, "/api/health?ready=1");

    const bare = request("/documents");
    prepareServerlessRequest(bare);
    assert.equal(bare.url, "/api/documents");
  });

  it("connects before the Express app handles the request", async () => {
    const order: string[] = [];
    const handler = createVercelHandler({
      connect: async () => {
        order.push("connect");
      },
      app: (_req, res) => {
        order.push("app");
        res.statusCode = 200;
        res.end("ok");
      },
    });
    const res = response();
    handler(request("/health"), res);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(order, ["connect", "app"]);
    assert.equal(res.statusCode, 200);
  });

  it("returns 503 when the database connection fails and does not call the app", async () => {
    let called = false;
    const handler = createVercelHandler({
      connect: async () => {
        throw new Error("network");
      },
      app: () => {
        called = true;
      },
    });
    const res = response();
    handler(request("/api/health"), res);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(called, false);
    assert.equal(res.statusCode, 503);
    assert.match(res.body, /database is unavailable/);
    assert.doesNotMatch(res.body, /network/);
  });

  it("caps Vercel uploads at 4 MB and leaves the local limit unchanged", () => {
    const configured = 20 * 1024 * 1024;
    assert.equal(vercelUploadBytes(configured, {}), configured);
    assert.equal(vercelUploadBytes(configured, { VERCEL: "1" }), 4 * 1024 * 1024);
  });
});
