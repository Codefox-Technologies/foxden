import type { Metadata } from "next";
import { requirePageUser } from "@/lib/auth/require-page-user";
export const metadata: Metadata = { title: "Agent console" };
export default async function ConsolePage() {
  await requirePageUser("/console");
  // The shell owns the persistent phone; navigating here reveals its workspace.
  return null;
}
