import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Response } from "express";
import { getHealth, healthResponse } from "../src/controllers/health.controller";
import { getDatabaseStatus } from "../src/config/database";

describe("health response", () => {
  it("returns the running payload when MongoDB is connected", () => {
    const { statusCode, body } = healthResponse(
      "connected",
      "2026-12-11T00:00:00.000Z",
    );

    assert.equal(statusCode, 200);
    assert.deepEqual(body, {
      success: true,
      message: "DocsLens API is running",
      database: { status: "connected" },
      timestamp: "2026-12-11T00:00:00.000Z",
    });
  });

  it("returns 503 when MongoDB is disconnected", () => {
    const { statusCode, body } = healthResponse(
      "disconnected",
      "2026-12-11T00:00:00.000Z",
    );

    assert.equal(statusCode, 503);
    assert.deepEqual(body, {
      success: false,
      message: "Database unavailable",
      database: { status: "disconnected" },
      timestamp: "2026-12-11T00:00:00.000Z",
    });
  });

  it("uses the current Mongoose connection state", () => {
    const state: { statusCode: number; body: unknown } = {
      statusCode: 0,
      body: undefined,
    };
    const res = {
      status(code: number) {
        state.statusCode = code;
        return res;
      },
      json(body: unknown) {
        state.body = body;
        return res;
      },
    };

    getHealth({} as never, res as unknown as Response);

    const status = getDatabaseStatus();
    assert.equal(state.statusCode, status === "connected" ? 200 : 503);
    assert.equal(
      (state.body as { database: { status: string } }).database.status,
      status,
    );
  });
});
