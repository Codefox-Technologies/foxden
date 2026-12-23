import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { sectionInAdmin } from "@/components/settings/sections";
import { settingsInAdmin } from "@/lib/in-admin";

/**
 * The tab title lives here because `app/settings/layout.tsx` is a client component and cannot export
 * `metadata`. While Admin manages people, `/settings/people` leads there too, so nobody lands on a read-only
 * copy.
 */
export const metadata: Metadata = { title: "Settings" };

export default async function SettingsSectionMetadata({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ section: string }>;
}) {
  const inAdmin = sectionInAdmin((await params).section, settingsInAdmin());
  if (inAdmin) redirect(inAdmin);
  return children;
}
