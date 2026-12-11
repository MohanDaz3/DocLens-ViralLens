import type { Metadata } from "next";
import { HomeScreen } from "./home-screen";

export const metadata: Metadata = {
  title: "Library · DocsLens",
  description: "Your DocsLens document library.",
};

export default function HomePage() {
  return <HomeScreen />;
}
