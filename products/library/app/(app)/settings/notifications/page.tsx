import type { Metadata } from "next";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { NotificationSettings } from "@/components/settings/NotificationSettings";
import { SettingsFrame } from "@/components/settings/SettingsFrame";

export const metadata: Metadata = { title: "Notification settings" };

/** Settings, Notifications (design §9): what reaches you, by topic, your digest, and what you watch. */
export default async function NotificationSettingsPage() {
  const user = await requirePageUser();
  return (
    <SettingsFrame page="notifications" manage={user.role === "admin"} description="What reaches you, in your inbox and by email, your digest, and what you watch.">
      <NotificationSettings viewer={viewerOf(user)} />
    </SettingsFrame>
  );
}
