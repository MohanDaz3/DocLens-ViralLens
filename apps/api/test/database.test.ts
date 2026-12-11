import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  connectToDatabase,
  databaseStatusFromReadyState,
  disconnectFromDatabase,
  getDatabaseStatus,
  redactConnectionDetails,
  type DatabaseClient,
} from "../src/config/database";

const secretUri =
  "mongodb+srv://user:secret-password@cluster.example.mongodb.net/doculens";

function silentLogger() {
  const messages: string[] = [];
  return {
    messages,
    info(details: Record<string, string>, message: string) {
      messages.push(`${message} ${JSON.stringify(details)}`);
    },
    error(details: Record<string, string>, message: string) {
      messages.push(`${message} ${JSON.stringify(details)}`);
    },
  };
}

function fakeClient(readyState = 0): DatabaseClient & { calls: number } {
  const client = {
    calls: 0,
    connection: {
      readyState,
      host: "cluster.example.mongodb.net",
      name: "doculens",
    },
    async connect(_uri: string) {
      client.calls += 1;
      client.connection.readyState = 1;
    },
    async disconnect() {
      client.connection.readyState = 0;
    },
  };
  return client;
}

describe("database connection", { concurrency: 1 }, () => {
  afterEach(async () => {
    await disconnectFromDatabase(fakeClient(0), silentLogger());
  });

  it("maps only the connected Mongoose ready state to connected", () => {
    assert.equal(databaseStatusFromReadyState(1), "connected");
    assert.equal(databaseStatusFromReadyState(0), "disconnected");
    assert.equal(databaseStatusFromReadyState(2), "disconnected");
    assert.equal(getDatabaseStatus(fakeClient(1)), "connected");
    assert.equal(getDatabaseStatus(fakeClient(0)), "disconnected");
  });

  it("connects once and does not log the connection string", async () => {
    const client = fakeClient(0);
    const log = silentLogger();
    let seenUri = "";
    client.connect = async (uri: string) => {
      seenUri = uri;
      client.calls += 1;
      client.connection.readyState = 1;
    };

    await connectToDatabase(client, log);
    await connectToDatabase(client, log);

    assert.equal(client.calls, 1);
    assert.match(seenUri, /^mongodb(\+srv)?:\/\//);
    const output = log.messages.join("\n");
    assert.match(output, /MongoDB connected/);
    assert.equal(output.includes(seenUri), false);
    assert.equal(output.includes("secret-password"), false);
  });

  it("shares one in-flight connection", async () => {
    const client = fakeClient(0);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    client.connect = async () => {
      client.calls += 1;
      await gate;
      client.connection.readyState = 1;
    };

    const first = connectToDatabase(client, silentLogger());
    const second = connectToDatabase(client, silentLogger());
    assert.equal(client.calls, 1);
    release();
    await Promise.all([first, second]);
    assert.equal(client.calls, 1);
  });

  it("redacts credentials when the connection fails", async () => {
    const client = fakeClient(0);
    const log = silentLogger();
    client.connect = async () => {
      throw new Error(`connect failed for ${secretUri}`);
    };

    await assert.rejects(
      () => connectToDatabase(client, log),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /Failed to connect to MongoDB/);
        assert.equal(error.message.includes("secret-password"), false);
        assert.equal(error.message.includes(secretUri), false);
        return true;
      },
    );

    const output = log.messages.join("\n");
    assert.match(output, /MongoDB connection failed/);
    assert.equal(output.includes("secret-password"), false);
    assert.equal(output.includes(secretUri), false);
  });

  it("closes an open connection", async () => {
    const client = fakeClient(1);
    let disconnected = false;
    client.disconnect = async () => {
      disconnected = true;
      client.connection.readyState = 0;
    };

    await disconnectFromDatabase(client, silentLogger());
    assert.equal(disconnected, true);
    assert.equal(client.connection.readyState, 0);
  });

  it("removes credentials from arbitrary driver errors", () => {
    const redacted = redactConnectionDetails(
      `Server selection failed: ${secretUri}`,
      "mongodb://localhost:27017/doculens",
    );
    assert.equal(redacted.includes("secret-password"), false);
    assert.match(redacted, /\[redacted\]/);
  });
});
