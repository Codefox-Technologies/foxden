"use client";
import { notFound, useParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { findSection } from "@/components/settings/sections";
import { useInstallWide, usePlayground } from "@/components/Providers";

/**
 * One route per section, so every part of settings is linkable
 * (`/settings/calendar` drops a teammate straight on the auto-join rules).
 * Unknown slugs 404 rather than silently rendering the default — a wrong link
 * should say it's wrong.
 *
 * An admin-only section reached by a member 404s for the same reason: the rail
 * does not offer it, so the only way here is a pasted link, and "no such page"
 * is a better answer than a panel that renders empty because every request it
 * makes comes back 403. The API enforces it too — this is legibility, not the
 * gate.
 */
export default function SettingsSectionPage() {
  const params = useParams<{ section: string }>();
  const { data: session, status } = useSession();
  const installWide = useInstallWide();
  const playground = usePlayground();
  const section = findSection(params?.section);
  if (!section) notFound();
  // Pages that cannot work on the playground are not there (sections.tsx).
  if (section.offInPlayground && playground) notFound();
  // The playground's own controls, for its operators only (lib/playground.ts).
  if (section.installWide && !installWide) notFound();
  // Wait for the session before judging: `undefined` during loading would 404
  // an admin's own People page for a frame.
  if (section.adminOnly && status !== "loading" && session?.user?.role !== "admin") notFound();
  return <section.Panel />;
}
