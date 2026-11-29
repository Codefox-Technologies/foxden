import { redirect } from "next/navigation";
import { spaceSettingsHref } from "@/components/spaces/SpaceSettingsFrame";

/**
 * People and settings opens on People. The page was one long screen before it had tabs, and a link to one of its
 * parts (`/s/<slug>/settings#space-ai`) still lands: the browser keeps the hash across this redirect, and the tabs
 * move to the one that holds it (SpaceSettingsTabs).
 */
export default async function SpaceSettingsIndex({ params }: { params: Promise<{ slug: string }> }) {
  redirect(spaceSettingsHref((await params).slug, "people"));
}
