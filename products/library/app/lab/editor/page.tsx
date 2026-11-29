import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EditorLab } from "./EditorLab";

// The editor lab: two sessions of the page editor on one page, for the parity tests (e2e/editor).
// Served only when LIBRARY_LAB=1, so it never ships enabled; read here rather than in
// lib/config/env.ts, whose schema needs a database the lab does not.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Editor lab", robots: { index: false } };

export default function EditorLabPage() {
  if (process.env.LIBRARY_LAB !== "1") notFound();
  return <EditorLab />;
}
