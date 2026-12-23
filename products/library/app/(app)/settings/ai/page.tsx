import type { Metadata } from "next";
import { requireAdminPageUser, viewerOf } from "@/lib/auth/require";
import { AiSettings } from "@/components/settings/AiSettings";
import { SettingsFrame } from "@/components/settings/SettingsFrame";

export const metadata: Metadata = { title: "AI" };

/** Settings, AI, a manager's: what AI does here for everyone, and who can read what it writes. One switch each. */
export default async function AiSettingsPage() {
  const user = await requireAdminPageUser();
  return (
    <SettingsFrame page="ai" manage>
      <AiSettings viewer={viewerOf(user)} />
    </SettingsFrame>
  );
}
