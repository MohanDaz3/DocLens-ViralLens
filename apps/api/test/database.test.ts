import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  classifyDatabaseConnectionError,
  connectToDatabase,
  DatabaseConnectionError,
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
      `Server selection failed: ${secretUri} password=secret-password authSource=admin`,
      secretUri,
    );
    assert.equal(redacted.includes("secret-password"), false);
    assert.equal(redacted.includes("authSource=admin"), false);
    assert.equal(redacted.includes(secretUri), false);
    assert.match(redacted, /\[redacted\]/);
  });

  it("classifies driver failures and keeps secrets out of the result", () => {
    const secret =
      "mongodb+srv://atlas-user:secret-password@cluster.example.mongodb.net/doculens?authSource=admin&retryWrites=true";
    const cases: Array<{ category: string; name: string; code: string | null; error: unknown }> = [
      {
        category: "authentication",
        name: "MongoServerError",
        code: "18",
        error: {
          name: "MongoServerError",
          code: 18,
          codeName: "AuthenticationFailed",
          message: `bad auth : authentication failed for secret-password atlas-user ${secret}`,
        },
      },
      {
        category: "dns",
        name: "MongoNetworkError",
        code: "ENOTFOUND",
        error: {
          name: "MongoNetworkError",
          code: "ENOTFOUND",
          message: `querySrv ENOTFOUND _mongodb._tcp.cluster.example.mongodb.net ${secret}`,
        },
      },
      {
        category: "server_selection",
        name: "MongoServerSelectionError",
        code: null,
        error: {
          name: "MongoServerSelectionError",
          message: `Server selection timed out after 10000 ms ${secret}`,
        },
      },
      {
        category: "tls",
        name: "MongoNetworkError",
        code: "ERR_TLS_CERT_ALTNAME_INVALID",
        error: {
          name: "MongoServerSelectionError",
          message: `Server selection timed out after 10000 ms ${secret}`,
          reason: {
            servers: new Map([
              [
                "shard.example.mongodb.net:27017",
                {
                  error: {
                    name: "MongoNetworkError",
                    code: "ERR_TLS_CERT_ALTNAME_INVALID",
                    message: `TLS handshake failed for secret-password ${secret}`,
                  },
                },
              ],
            ]),
          },
        },
      },
      {
        category: "network",
        name: "MongoNetworkError",
        code: "ECONNREFUSED",
        error: {
          name: "MongoNetworkError",
          code: "ECONNREFUSED",
          message: `connect ECONNREFUSED 127.0.0.1:27017 ${secret}`,
        },
      },
      {
        category: "invalid_connection_string",
        name: "MongoParseError",
        code: null,
        error: {
          name: "MongoParseError",
          message: `Invalid connection string ${secret}`,
        },
      },
      {
        category: "tls",
        name: "MongoNetworkError",
        code: "ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR",
        error: {
          name: "MongooseServerSelectionError",
          message: `Server selection timed out after 10000 ms ${secret}`,
          cause: {
            name: "MongoNetworkError",
            message: "connection closed",
            cause: {
              name: "Error",
              code: "ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR",
              message: `tlsv1 alert internal error ${secret} secret-password`,
            },
          },
        },
      },
      {
        category: "driver",
        name: "MongoServerError",
        code: "50",
        error: {
          name: "MongoServerError",
          code: 50,
          message: `operation exceeded time limit ${secret}`,
        },
      },
    ];

    for (const item of cases) {
      const failure = classifyDatabaseConnectionError(item.error, secret);
      const encoded = JSON.stringify(failure);
      assert.equal(failure.category, item.category);
      assert.equal(failure.name, item.name);
      assert.equal(failure.code, item.code);
      assert.equal(encoded.includes("secret-password"), false);
      assert.equal(encoded.includes("atlas-user"), false);
      assert.equal(encoded.includes("mongodb+srv://"), false);
      assert.equal(encoded.includes("authSource=admin"), false);
      assert.equal(encoded.includes("cluster.example.mongodb.net"), false);
    }
  });

  it("logs the failure category without credentials when authentication fails", async () => {
    const client = fakeClient(0);
    const log = silentLogger();
    client.connect = async () => {
      throw Object.assign(new Error(`bad auth : authentication failed ${secretUri} password=secret-password`), {
        name: "MongoServerError",
        code: 18,
        codeName: "AuthenticationFailed",
      });
    };

    await assert.rejects(
      () => connectToDatabase(client, log),
      (error: unknown) => {
        assert.ok(error instanceof DatabaseConnectionError);
        assert.equal(error.failure.category, "authentication");
        assert.equal(error.failure.name, "MongoServerError");
        assert.equal(error.failure.code, "18");
        assert.equal(error.message.includes("secret-password"), false);
        assert.equal(error.message.includes(secretUri), false);
        return true;
      },
    );

    const output = log.messages.join("\n");
    assert.match(output, /MongoDB connection failed/);
    assert.match(output, /"category":"authentication"/);
    assert.match(output, /"errorCode":"18"/);
    assert.equal(output.includes("secret-password"), false);
    assert.equal(output.includes(secretUri), false);
  });
});
