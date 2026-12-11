import type { Metadata } from "next";
import { AuthScreen } from "@/components/auth/AuthScreen";
import { LoginForm } from "@/components/auth/LoginForm";

export const metadata: Metadata = {
  title: "Sign in · DocsLens",
  description: "Sign in to DocsLens.",
};

export default function LoginPage() {
  return (
    <AuthScreen title="Sign in">
      <LoginForm />
    </AuthScreen>
  );
}
