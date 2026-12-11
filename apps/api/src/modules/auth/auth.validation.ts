import { z } from "zod";
import type { FieldError, LoginInput, RegistrationInput } from "./auth.types";

const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(72, "Password must be at most 72 characters")
  .refine((value) => /[A-Za-z]/.test(value), {
    message: "Password must include a letter",
  })
  .refine((value) => /\d/.test(value), {
    message: "Password must include a number",
  });

const registrationSchema = z
  .object({
    name: z
      .string({ error: "Name is required" })
      .trim()
      .min(1, "Name is required")
      .max(80, "Name must be at most 80 characters"),
    email: z
      .string({ error: "Email is required" })
      .trim()
      .toLowerCase()
      .email("Enter a valid email address"),
    password: passwordSchema,
    confirmPassword: z.string({ error: "Confirm your password" }),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    message: "Passwords do not match",
  });

const loginSchema = z.object({
  email: z
    .string({ error: "Email is required" })
    .trim()
    .toLowerCase()
    .email("Enter a valid email address"),
  password: z.string({ error: "Password is required" }).min(1, "Password is required"),
});

function fieldErrors(error: z.ZodError): FieldError[] {
  return error.issues.map((issue) => ({
    path: issue.path.join(".") || "body",
    message: issue.message,
  }));
}

export function parseRegistration(
  body: unknown,
): { success: true; data: RegistrationInput } | { success: false; errors: FieldError[] } {
  const parsed = registrationSchema.safeParse(body);
  if (!parsed.success) {
    return { success: false, errors: fieldErrors(parsed.error) };
  }
  return { success: true, data: parsed.data };
}

export function parseLogin(
  body: unknown,
): { success: true; data: LoginInput } | { success: false; errors: FieldError[] } {
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return { success: false, errors: fieldErrors(parsed.error) };
  }
  return { success: true, data: parsed.data };
}
