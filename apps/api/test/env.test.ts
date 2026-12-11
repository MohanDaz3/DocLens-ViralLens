import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseEnv } from "../src/config/env";

const atlasUri =
  "mongodb+srv://user:secret-password@cluster.example.mongodb.net/doculens";

describe("parseEnv MONGODB_URI", () => {
  it("accepts a MongoDB Atlas connection string", () => {
    const env = parseEnv({ MONGODB_URI: atlasUri });
    assert.equal(env.MONGODB_URI, atlasUri);
  });

  it("accepts a standard MongoDB connection string", () => {
    const uri = "mongodb://localhost:27017/doculens";
    const env = parseEnv({ MONGODB_URI: uri });
    assert.equal(env.MONGODB_URI, uri);
  });

  it("fails when MONGODB_URI is missing", () => {
    assert.throws(
      () => parseEnv({}),
      /MONGODB_URI is required/,
    );
  });

  it("fails when MONGODB_URI is empty", () => {
    assert.throws(
      () => parseEnv({ MONGODB_URI: "   " }),
      /MONGODB_URI is required/,
    );
  });

  it("fails when MONGODB_URI is not a MongoDB connection string", () => {
    assert.throws(
      () => parseEnv({ MONGODB_URI: "https://example.com/db" }),
      /mongodb:\/\/ or mongodb\+srv:\/\//,
    );
  });

  it("fails when the example placeholders have not been replaced", () => {
    assert.throws(
      () =>
        parseEnv({
          MONGODB_URI:
            "mongodb+srv://<username>:<password>@<cluster-url>/doculens",
        }),
      /placeholder values/,
    );
  });
});
