import type { Metadata } from "next";
import { requireAdminPageUser, viewerOf } from "@/lib/auth/require";
import { BrainSettings } from "@/components/brain/BrainSettings";
import { SettingsFrame } from "@/components/settings/SettingsFrame";

export const metadata: Metadata = { title: "Brain" };

/** Settings, Brain (B1), an admin's: who the brain acts as, each part's switch and cap, and its run log. */
export default async function BrainSettingsPage() {
  const user = await requireAdminPageUser();
  return (
    <SettingsFrame page="brain" manage description="The work Vulpes does on its own: call notes, follow-ups, briefings and the gardener.">
      <BrainSettings admin={viewerOf(user)} />
    </SettingsFrame>
  );
}
