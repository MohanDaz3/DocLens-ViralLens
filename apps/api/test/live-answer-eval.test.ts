import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DatabaseConnectionError } from "../src/config/database-error";
import {
  evaluationStackEnabled,
  formatEvaluationFailure,
  readEvaluationDocument,
  resolveImportedMongoose,
} from "../src/evaluation/live-answer-eval";

const documentId = "6b1ccca5ad7a79ebcbcd118c";

describe("live answer evaluation mongoose import", () => {
  it("reproduces the TypeError from the module namespace and uses the default connection", async () => {
    let lookups = 0;
    let generationCalls = 0;
    const namespace = {
      Types: { ObjectId: function ObjectId(this: unknown) { return this; } },
      default: {
        Types: {
          ObjectId: class ObjectId { constructor(readonly value: string) {} },
        },
        connection: {
          collection(name: string) {
            return {
              async findOne(filter: { _id?: { value?: string } }) {
                lookups += 1;
                assert.equal(name, "documents");
                assert.equal(filter._id?.value, documentId);
                return {
                  originalName: "northstar-evaluation.pdf",
                  owner: { toString() { return "owner-1"; } },
                };
              },
            };
          },
        },
      },
    };
    const unresolved = namespace as unknown as { connection: { collection(name: string): unknown } };
    assert.throws(
      () => unresolved.connection.collection("documents"),
      (error: unknown) => error instanceof TypeError && /collection/.test(error.message),
    );
    const owned = await readEvaluationDocument(resolveImportedMongoose(namespace), documentId, "northstar-evaluation.pdf");
    assert.deepEqual(owned, { ownerId: "owner-1" });
    assert.equal(lookups, 1);
    assert.equal(generationCalls, 0);
  });

  it("reports the stage and a redacted message without a stack unless debug is enabled", () => {
    const failure = new TypeError("Cannot read properties of undefined (reading 'collection') mongodb+srv://user:secret@cluster.example/doculens AIzaSyDUMMYKEYVALUE123456");
    failure.stack = "TypeError: mongodb+srv://user:secret@cluster.example/doculens\n    at evaluate-answers.ts:44:80";
    const quiet = formatEvaluationFailure(failure, "resolve_document", false);
    assert.match(quiet, /Answer evaluation failed at resolve_document \(TypeError\)/);
    assert.match(quiet, /reading 'collection'/);
    assert.equal(quiet.includes("secret"), false);
    assert.equal(quiet.includes("mongodb+srv://"), false);
    assert.equal(quiet.includes("AIzaSyDUMMYKEYVALUE123456"), false);
    assert.equal(quiet.includes("evaluate-answers.ts:44"), false);
    const verbose = formatEvaluationFailure(failure, "resolve_document", true);
    assert.match(verbose, /evaluate-answers\.ts:44/);
    assert.equal(verbose.includes("secret"), false);
    assert.equal(evaluationStackEnabled({ NODE_ENV: "test" }), false);
    assert.equal(evaluationStackEnabled({ NODE_ENV: "development" }), true);
    assert.equal(evaluationStackEnabled({ DEBUG: "1" }), true);
    const connection = new DatabaseConnectionError({
      category: "tls",
      name: "MongoNetworkError",
      code: "ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR",
      detail: "MongoDB TLS handshake failed.",
    });
    const reported = formatEvaluationFailure(connection, "connect_database", false);
    assert.match(reported, /connect_database \(DatabaseConnectionError\)/);
    assert.match(reported, /TLS handshake failed/);
  });
});
