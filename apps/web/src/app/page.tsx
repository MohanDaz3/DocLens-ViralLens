import type { Metadata } from "next";
import { EntryGate } from "./entry-gate";

export const metadata: Metadata = {
  title: "DocsLens",
  description: "Sign in to DocsLens.",
};

export default function EntryPage() {
  return <EntryGate />;
}
