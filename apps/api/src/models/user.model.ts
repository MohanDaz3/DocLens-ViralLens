import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";

const roles = ["user", "admin"] as const;

const userSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    role: {
      type: String,
      enum: roles,
      default: "user",
      required: true,
    },
    isActive: {
      type: Boolean,
      default: true,
      required: true,
    },
    emailVerified: {
      type: Boolean,
      default: false,
      required: true,
    },
    refreshTokenHash: {
      type: String,
      required: false,
      select: false,
    },
    refreshTokenExpiresAt: {
      type: Date,
      required: false,
      select: false,
    },
    previousRefreshTokenHash: {
      type: String,
      required: false,
      select: false,
    },
    refreshRotatedAt: {
      type: Date,
      required: false,
      select: false,
    },
  },
  {
    timestamps: true,
  },
);

userSchema.index({ email: 1 }, { unique: true });

userSchema.set("toJSON", {
  transform(_document, record) {
    const output = record as Record<string, unknown>;
    delete output.passwordHash;
    delete output.refreshTokenHash;
    delete output.refreshTokenExpiresAt;
    delete output.previousRefreshTokenHash;
    delete output.refreshRotatedAt;
    return output;
  },
});

export type UserRole = (typeof roles)[number];
export type User = InferSchemaType<typeof userSchema>;
export type UserDocument = mongoose.HydratedDocument<User>;

export const UserModel: Model<User> =
  (mongoose.models.User as Model<User> | undefined) ??
  mongoose.model<User>("User", userSchema);
