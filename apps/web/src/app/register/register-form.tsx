"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { PasswordField } from "@/components/auth/PasswordField";
import { postJson, type PublicUser } from "@/lib/api";
import { noteSignedIn } from "@/lib/auth-store";

const fieldClass =
  "h-11 w-full rounded-xl border border-line bg-paper px-3 text-sm font-normal text-ink outline-none transition-colors focus:border-teal focus-visible:ring-2 focus-visible:ring-teal/30";

export function RegisterForm() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const router = useRouter();

  const mismatch = confirmPassword.length > 0 && password !== confirmPassword;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (password !== confirmPassword) return;
    setPending(true);

    try {
      const created = await postJson<{ user: PublicUser }>("/api/auth/register", {
        name,
        email,
        password,
        confirmPassword,
      });

      if (!created.success) {
        const detail = created.errors?.[0]?.message;
        setError(detail ?? created.message);
        return;
      }

      const signedIn = await postJson<{ user: PublicUser; accessToken: string }>(
        "/api/auth/login",
        { email: email.trim(), password },
      );

      if (!signedIn.success || !signedIn.data.accessToken) {
        setError("Account created. Sign in to open your library.");
        return;
      }

      noteSignedIn(signedIn.data.user, signedIn.data.accessToken);
      router.push("/home");
    } catch {
      setError("Could not reach the DocsLens API.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <label className="flex flex-col gap-2 text-sm font-medium">
        Name
        <input
          type="text"
          name="name"
          autoComplete="name"
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
          className={fieldClass}
        />
      </label>
      <label className="flex flex-col gap-2 text-sm font-medium">
        Email
        <input
          type="email"
          name="email"
          autoComplete="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          className={fieldClass}
        />
      </label>
      <PasswordField
        label="Password"
        name="password"
        autoComplete="new-password"
        required
        value={password}
        onChange={setPassword}
        className={fieldClass}
      />
      <PasswordField
        label="Confirm password"
        name="confirmPassword"
        autoComplete="new-password"
        required
        value={confirmPassword}
        onChange={setConfirmPassword}
        className={fieldClass}
        invalid={mismatch}
        error={mismatch ? "Passwords do not match" : undefined}
      />
      {error ? (
        <p className="text-sm text-red-800" role="alert">
          {error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={pending}
        className="mt-2 inline-flex h-11 items-center justify-center rounded-full bg-teal px-5 text-sm font-medium text-paper transition-colors hover:bg-ink disabled:opacity-60"
      >
        {pending ? "Creating account…" : "Create account"}
      </button>
      <p className="text-sm text-muted">
        Already have an account?{" "}
        <Link href="/login" className="font-medium text-teal hover:text-ink">
          Sign in
        </Link>
      </p>
    </form>
  );
}
