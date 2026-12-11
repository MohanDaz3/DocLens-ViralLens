import assert from "node:assert/strict";
import { describe, it } from "node:test";
import mongoose from "mongoose";
import { DocumentPageModel } from "../src/models/document-page.model";

describe("Document page model", () => {
  it("requires a document, owner, and page number", async () => {
    const page = new DocumentPageModel({});
    const error = await page.validate().then(
      () => undefined,
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof mongoose.Error.ValidationError);
    assert.ok(error.errors.documentId);
    assert.ok(error.errors.owner);
    assert.ok(error.errors.pageNumber);
    assert.ok(error.errors.characterCount);
    assert.ok(error.errors.hasExtractableText);
    assert.ok(error.errors.extractionVersion);
    assert.ok(error.errors.extractionAttemptId);
  });

  it("stores an empty page without treating the text as missing", async () => {
    const page = new DocumentPageModel({
      documentId: new mongoose.Types.ObjectId(),
      owner: new mongoose.Types.ObjectId(),
      pageNumber: 2,
      text: "",
      characterCount: 0,
      hasExtractableText: false,
      extractionVersion: "1",
      extractionAttemptId: "a".repeat(24),
    });
    await page.validate();
    const json = page.toJSON() as Record<string, unknown>;
    assert.equal(json.text, "");
    assert.equal(Object.hasOwn(json, "owner"), false);
    assert.equal(Object.hasOwn(json, "extractionAttemptId"), false);
    assert.equal(mongoose.models.DocumentPage, DocumentPageModel);
  });

  it("indexes pages by document and owner", () => {
    const indexes = DocumentPageModel.schema.indexes();
    assert.ok(
      indexes.some(
        ([fields, options]) =>
          fields.documentId === 1 && fields.pageNumber === 1 && options.unique === true,
      ),
    );
    assert.ok(indexes.some(([fields]) => fields.owner === 1 && fields.documentId === 1));
  });
});
