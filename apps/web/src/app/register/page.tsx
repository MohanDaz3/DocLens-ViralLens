import type { Metadata } from "next";
import { AuthScreen } from "@/components/auth/AuthScreen";
import { RegisterForm } from "./register-form";

export const metadata: Metadata = {
  title: "Create account · DocsLens",
  description: "Create a DocsLens account.",
};

export default function RegisterPage() {
  return (
    <AuthScreen title="Create account">
      <RegisterForm />
    </AuthScreen>
  );
}
