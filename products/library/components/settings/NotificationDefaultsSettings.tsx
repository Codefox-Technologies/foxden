import { getDb } from "@/lib/db/client";
import { organisationDefaults } from "@/lib/notifications/defaults";
import type { Viewer } from "@/lib/spaces/access";
import { NotificationDefaults } from "./NotificationChoices";
import { timeZones } from "./NotificationSettings";

/**
 * Settings, Company, a manager's (design §9): what everyone gets until they choose for
 * themselves, on their own Notifications page. Drawn open, at the page's width: it is the page's main job.
 */
export async function NotificationDefaultsSettings({ viewer }: { viewer: Viewer }) {
  if (viewer.role !== "admin") return null;
  const organisation = await organisationDefaults(getDb(), viewer.organisationId);
  return (
    <section className="lib-section" aria-labelledby="settings-notification-defaults">
      <h2 id="settings-notification-defaults">What everyone is told</h2>
      <p className="lib-lede">Until a person chooses for themselves, on their own Notifications page.</p>
      <NotificationDefaults defaults={organisation} zones={timeZones(organisation.timeZone)} />
    </section>
  );
}
