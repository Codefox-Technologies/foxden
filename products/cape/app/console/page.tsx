import type { Metadata } from "next";
import { requirePageUser } from "@/lib/auth/require-page-user";
export const metadata: Metadata = { title: "Phone" };
export default async function ConsolePage() {
  await requirePageUser();
  // The shell owns the persistent phone; navigating here reveals its workspace.
  return null;
}
