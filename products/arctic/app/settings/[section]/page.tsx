"use client";
import { notFound, useParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { findSection } from "@/components/settings/sections";
import { useInstallWide, usePlayground } from "@/components/Providers";

/**
 * An admin-only section 404s for a member, as an unknown one does. This is legibility, not the gate: the API
 * enforces it.
 */
export default function SettingsSectionPage() {
  const params = useParams<{ section: string }>();
  const { data: session, status } = useSession();
  const installWide = useInstallWide();
  const playground = usePlayground();
  const section = findSection(params?.section);
  if (!section) notFound();
  if (section.offInPlayground && playground) notFound();
  // The playground's own controls, for its operators only.
  if (section.installWide && !installWide) notFound();
  // Wait for the session: judging while it loads would 404 an admin's own page for a frame.
  if (section.adminOnly && status !== "loading" && session?.user?.role !== "admin") notFound();
  return <section.Panel />;
}
