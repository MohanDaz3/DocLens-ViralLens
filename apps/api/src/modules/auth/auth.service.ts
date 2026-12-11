import { HttpError } from "../../utils/http-error";
import { UserModel } from "../../models/user.model";
import type {
  LoginInput,
  NewUser,
  PublicUser,
  RegistrationInput,
  StoredUser,
  UserStore,
} from "./auth.types";
import { comparePassword, hashPassword } from "./password.service";

const INVALID_CREDENTIALS = "Invalid email or password.";

let timingHash: Promise<string> | null = null;

function comparisonHash(): Promise<string> {
  timingHash ??= hashPassword("timing-equalization");
  return timingHash;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code: unknown }).code === 11000
  );
}

function asRole(role: string): StoredUser["role"] {
  return role === "admin" ? "admin" : "user";
}

function toStoredUser(user: {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: string;
  isActive: boolean;
  emailVerified: boolean;
  createdAt: Date;
  updatedAt: Date;
}): StoredUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    passwordHash: user.passwordHash,
    role: asRole(user.role),
    isActive: user.isActive,
    emailVerified: user.emailVerified,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

export function toPublicUser(user: {
  id: string;
  name: string;
  email: string;
  role: StoredUser["role"];
  isActive: boolean;
  emailVerified: boolean;
  createdAt: Date;
  updatedAt: Date;
}): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
    emailVerified: user.emailVerified,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

const mongooseUserStore: UserStore = {
  async findByEmail(email) {
    const user = await UserModel.findOne({ email }).select("+passwordHash");
    if (!user) {
      return null;
    }
    const passwordHash = user.get("passwordHash");
    if (typeof passwordHash !== "string") {
      throw new HttpError(500, "Internal server error");
    }
    return toStoredUser({
      id: user.id,
      name: user.name,
      email: user.email,
      passwordHash,
      role: user.role,
      isActive: user.isActive,
      emailVerified: user.emailVerified,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    });
  },

  async create(input: NewUser) {
    try {
      const user = await UserModel.create({
        name: input.name,
        email: input.email,
        passwordHash: input.passwordHash,
        role: "user",
      });
      return toStoredUser({
        id: user.id,
        name: user.name,
        email: user.email,
        passwordHash: input.passwordHash,
        role: user.role,
        isActive: user.isActive,
        emailVerified: user.emailVerified,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      });
    } catch (error: unknown) {
      if (isDuplicateKeyError(error)) {
        throw new HttpError(409, "An account with this email already exists.");
      }
      throw error;
    }
  },
};

export async function registerUser(
  input: RegistrationInput,
  store: UserStore = mongooseUserStore,
): Promise<PublicUser> {
  const email = input.email.trim().toLowerCase();
  const existing = await store.findByEmail(email);
  if (existing) {
    throw new HttpError(409, "An account with this email already exists.");
  }

  const passwordHash = await hashPassword(input.password);
  try {
    const user = await store.create({
      name: input.name.trim(),
      email,
      passwordHash,
    });
    return toPublicUser(user);
  } catch (error: unknown) {
    if (error instanceof HttpError) {
      throw error;
    }
    if (isDuplicateKeyError(error)) {
      throw new HttpError(409, "An account with this email already exists.");
    }
    throw error;
  }
}

export async function loginUser(
  input: LoginInput,
  store: UserStore = mongooseUserStore,
): Promise<PublicUser> {
  const email = input.email.trim().toLowerCase();
  const user = await store.findByEmail(email);
  const passwordHash = user?.passwordHash ?? (await comparisonHash());
  const passwordMatches = await comparePassword(input.password, passwordHash);

  if (!user || !passwordMatches) {
    throw new HttpError(401, INVALID_CREDENTIALS);
  }

  if (!user.isActive) {
    throw new HttpError(403, "This account is inactive.");
  }

  return toPublicUser(user);
}
