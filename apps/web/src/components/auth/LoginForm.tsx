"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { postJson, type PublicUser } from "@/lib/api";
import { noteSignedIn } from "@/lib/auth-store";

type FieldName = "email" | "password";

const fieldClass =
  "h-11 w-full rounded-xl border border-line bg-paper px-3 text-sm text-ink outline-none transition-colors placeholder:text-[#a89888] focus:border-teal focus-visible:ring-2 focus-visible:ring-teal/30";

export function LoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldName, string>>>({});
  const [formError, setFormError] = useState("");
  const [status, setStatus] = useState<"idle" | "loading">("idle");
  const router = useRouter();

  function validate() {
    const next: Partial<Record<FieldName, string>> = {};
    const trimmedEmail = email.trim();

    if (!trimmedEmail) {
      next.email = "Enter your email address.";
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      next.email = "Enter a valid email address.";
    }

    if (!password) {
      next.password = "Enter your password.";
    }

    return next;
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    const nextErrors = validate();
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setStatus("loading");

    try {
      const result = await postJson<{ user: PublicUser; accessToken: string }>(
        "/api/auth/login",
        {
          email: email.trim(),
          password,
        },
      );

      if (!result.success || !result.data.accessToken) {
        setFormError(
          result.success
            ? "Sign-in did not return an access token."
            : result.message || "Invalid email or password.",
        );
        setStatus("idle");
        return;
      }

      noteSignedIn(result.data.user, result.data.accessToken);
      router.push("/home");
    } catch {
      setFormError("Could not reach the DocsLens API.");
      setStatus("idle");
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <label className="flex flex-col gap-2 text-sm font-medium">
        Email
        <input
          type="email"
          name="email"
          autoComplete="email"
          value={email}
          aria-invalid={Boolean(fieldErrors.email)}
          aria-describedby={fieldErrors.email ? "email-error" : undefined}
          onChange={(event) => setEmail(event.target.value)}
          className={fieldClass}
        />
        {fieldErrors.email ? (
          <span id="email-error" className="text-sm font-normal text-red-800">
            {fieldErrors.email}
          </span>
        ) : null}
      </label>

      <label className="flex flex-col gap-2 text-sm font-medium">
        Password
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          value={password}
          aria-invalid={Boolean(fieldErrors.password)}
          aria-describedby={fieldErrors.password ? "password-error" : undefined}
          onChange={(event) => setPassword(event.target.value)}
          className={fieldClass}
        />
        {fieldErrors.password ? (
          <span id="password-error" className="text-sm font-normal text-red-800">
            {fieldErrors.password}
          </span>
        ) : null}
      </label>

      {formError ? (
        <p className="text-sm text-red-800" role="alert">
          {formError}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={status === "loading"}
        className="mt-2 inline-flex h-11 items-center justify-center rounded-full bg-teal text-sm font-medium text-paper transition-colors hover:bg-ink disabled:cursor-not-allowed disabled:opacity-50"
      >
        {status === "loading" ? "Signing in…" : "Sign in"}
      </button>

      <p className="text-sm text-muted">
        New here?{" "}
        <Link href="/register" className="font-medium text-teal hover:text-ink">
          Create an account
        </Link>
      </p>
    </form>
  );
}
