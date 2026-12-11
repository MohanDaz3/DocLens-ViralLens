import assert from "node:assert/strict";
import { describe, it } from "node:test";
import mongoose from "mongoose";
import { UserModel } from "../src/models/user.model";

describe("User model", () => {
  it("requires a name, email, and password hash", async () => {
    const user = new UserModel({});
    const error = await user.validate().then(
      () => undefined,
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof mongoose.Error.ValidationError);
    assert.ok(error.errors.name);
    assert.ok(error.errors.email);
    assert.ok(error.errors.passwordHash);
  });

  it("normalizes email and applies safe defaults", async () => {
    const user = new UserModel({
      name: "  Ada Lovelace  ",
      email: "  Ada@Example.com  ",
      passwordHash: "hash",
    });

    await user.validate();
    assert.equal(user.name, "Ada Lovelace");
    assert.equal(user.email, "ada@example.com");
    assert.equal(user.role, "user");
    assert.equal(user.isActive, true);
    assert.equal(user.emailVerified, false);
  });

  it("rejects an unknown role", async () => {
    const user = new UserModel({
      name: "Ada",
      email: "ada@example.com",
      passwordHash: "hash",
      role: "owner",
    });
    const error = await user.validate().then(
      () => undefined,
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof mongoose.Error.ValidationError);
    assert.ok(error.errors.role);
  });

  it("keeps a unique email index and hides secrets from JSON", () => {
    const emailIndex = UserModel.schema
      .indexes()
      .find(([fields]) => fields.email === 1);
    assert.equal(emailIndex?.[1].unique, true);

    const user = new UserModel({
      name: "Ada",
      email: "ada@example.com",
      passwordHash: "secret-hash",
      refreshTokenHash: "refresh-hash",
      previousRefreshTokenHash: "previous-hash",
    });
    const json = user.toJSON() as Record<string, unknown>;
    assert.equal(Object.hasOwn(json, "passwordHash"), false);
    assert.equal(Object.hasOwn(json, "refreshTokenHash"), false);
    assert.equal(Object.hasOwn(json, "previousRefreshTokenHash"), false);
    assert.equal(mongoose.models.User, UserModel);
  });
});
