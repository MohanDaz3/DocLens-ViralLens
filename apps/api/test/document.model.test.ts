import assert from "node:assert/strict";
import { describe, it } from "node:test";
import mongoose from "mongoose";
import { DocumentModel } from "../src/models/document.model";

describe("Document model", () => {
  it("requires ownership and file metadata", async () => {
    const document = new DocumentModel({});
    const error = await document.validate().then(
      () => undefined,
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof mongoose.Error.ValidationError);
    assert.ok(error.errors.owner);
    assert.ok(error.errors.originalName);
    assert.ok(error.errors.storedName);
    assert.ok(error.errors.mimeType);
    assert.ok(error.errors.size);
    assert.ok(error.errors.storageKey);
    assert.ok(error.errors.storageProvider);
  });

  it("defaults status to uploaded and hides storage details", async () => {
    const document = new DocumentModel({
      owner: new mongoose.Types.ObjectId(),
      originalName: "notes.pdf",
      storedName: "11111111-1111-4111-8111-111111111111.pdf",
      mimeType: "application/pdf",
      size: 12,
      storageKey: "111111111111111111111111",
      storageProvider: "gridfs",
    });
    await document.validate();
    assert.equal(document.status, "uploaded");
    document.extractionAttemptId = "attempt-1";
    document.chunkingAttemptId = "chunk-attempt";
    document.embeddingAttemptId = "embed-attempt";
    document.status = "ocr_required";
    await document.validate();
    const json = document.toJSON() as Record<string, unknown>;
    assert.equal(Object.hasOwn(json, "storageKey"), false);
    assert.equal(Object.hasOwn(json, "storedName"), false);
    assert.equal(Object.hasOwn(json, "storageProvider"), false);
    assert.equal(Object.hasOwn(json, "extractionAttemptId"), false);
    assert.equal(Object.hasOwn(json, "chunkingAttemptId"), false);
    assert.equal(Object.hasOwn(json, "embeddingAttemptId"), false);
    assert.equal(json.status, "ocr_required");
  });

  it("indexes the library by owner and creation date", () => {
    const indexes = DocumentModel.schema.indexes().map(([fields]) => fields);
    assert.ok(indexes.some((fields) => fields.owner === 1 && fields.originalName === 1));
    assert.ok(indexes.some((fields) => fields.owner === 1 && fields.createdAt === -1));
    assert.ok(
      indexes.some((fields) => fields.owner === 1 && fields.status === 1 && fields.createdAt === -1),
    );
    assert.equal(mongoose.models.Document, DocumentModel);
  });

  it("still accepts a legacy local provider and rejects an unknown one", async () => {
    const legacy = new DocumentModel({
      owner: new mongoose.Types.ObjectId(),
      originalName: "old.pdf",
      storedName: "11111111-1111-4111-8111-111111111111.pdf",
      mimeType: "application/pdf",
      size: 12,
      storageKey: "11111111-1111-4111-8111-111111111111.pdf",
      storageProvider: "local",
    });
    await legacy.validate();

    const unknown = new DocumentModel({
      owner: new mongoose.Types.ObjectId(),
      originalName: "old.pdf",
      storedName: "file.pdf",
      mimeType: "application/pdf",
      size: 12,
      storageKey: "111111111111111111111111",
      storageProvider: "s3",
    });
    const error = await unknown.validate().then(
      () => undefined,
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof mongoose.Error.ValidationError);
    assert.ok(error.errors.storageProvider);
  });
});
