import type { UserRole } from "../../models/user.model";

export type FieldError = {
  path: string;
  message: string;
};

export type PublicUser = {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  isActive: boolean;
  emailVerified: boolean;
  createdAt: string;
  updatedAt: string;
};

export type RegistrationInput = {
  name: string;
  email: string;
  password: string;
  confirmPassword: string;
};

export type LoginInput = {
  email: string;
  password: string;
};

export type StoredUser = {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  isActive: boolean;
  emailVerified: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type NewUser = {
  name: string;
  email: string;
  passwordHash: string;
};

export type UserStore = {
  findByEmail: (email: string) => Promise<StoredUser | null>;
  create: (input: NewUser) => Promise<StoredUser>;
};
