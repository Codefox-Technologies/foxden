import { email as mailConfig } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { allChoices, noticeSettingsOf } from "@/lib/notifications/choices";
import { organisationDefaults } from "@/lib/notifications/defaults";
import type { Viewer } from "@/lib/spaces/access";
import { listWatching } from "@/lib/watches/read";
import { WatchingList } from "@/components/watches/WatchingList";
import { NotificationChoices } from "./NotificationChoices";
import { NotificationTabs } from "./NotificationTabs";

/** Every IANA zone this runtime knows, for the zone pickers: Intl's own list, never one kept here. */
export function timeZones(...keep: string[]): string[] {
  const known = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return [...new Set([...known, "UTC", ...keep])].sort();
}

/**
 * Settings, Notifications (design §9): where what Library tells a person reaches them, by
 * topic, with their digest, its hour and time zone, and, on its own tab, what they watch. Each person's choice wins,
 * then their company's (a manager sets those on Settings, Company: `NotificationDefaultsSettings`), then §9's.
 */
export async function NotificationSettings({ viewer }: { viewer: Viewer }) {
  const db = getDb();
  const [choices, settings, watching, organisation] = await Promise.all([allChoices(db, viewer), noticeSettingsOf(db, viewer), listWatching(db, viewer), organisationDefaults(db, viewer.organisationId)]);
  const zones = timeZones(settings.timeZone, organisation.timeZone);
  return (
    <section className="lib-section" aria-label="Your notifications">
      <NotificationTabs
        watched={watching.pages.length + watching.spaces.length}
        choices={<NotificationChoices choices={choices} settings={settings} mail={mailConfig() !== null} zones={zones} organisation={organisation} />}
        watching={<WatchingList watching={watching} />}
      />
    </section>
  );
}
