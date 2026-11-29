"use client";
import { useRouter } from "next/navigation";
import { Tabs } from "@/packages/brand/react/Tabs";
import { tabIds } from "@/packages/brand/react/tabs-state";
import { SETTINGS_PAGE_NAMES } from "@codefox/shared/access";

/* The six sections of Settings. Each was its own route earlier
   so moving from Slack to Staff cost a document, a workspace fetch and a
   whole-page skeleton, for two sections of the same screen.

   In the suite's order (`SETTINGS_GROUPS` in `@codefox/shared/access`): the
   workspace's five, how Culpeo is set up for the team, then the server's one.
   The pages every product has wear the suite's names; the ids are the routes
   and stay, so `?tab=staff` is still the People tab.

   Connected to Codefox Admin there are five: Admin updates and restarts every
   product from one page, so the Updates tab is not drawn (a setting has one
   home) and `/settings?tab=updates` leads there (`app/settings/page.tsx`). */
export const SETTINGS_TABS = [
  { id: "widget", label: "Website widget" },
  { id: "slack", label: "Slack" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "staff", label: SETTINGS_PAGE_NAMES.people },
  { id: "data", label: "Data export" },
  { id: "updates", label: SETTINGS_PAGE_NAMES.updates },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];

/** What the People tab is called while Codefox Admin manages people: the one choice that stays Culpeo's. */
export const INBOXES_TAB = "Inboxes";

/** `?tab=` as a tab. Absent or unknown is the widget tab, never a blank screen; so is a tab that is not drawn. */
export function readTab(value: string | null, updatesInAdmin = false, whatsapp = true): SettingsTab {
  if (value === "updates" && updatesInAdmin) return "widget";
  if (value === "whatsapp" && !whatsapp) return "widget";
  return SETTINGS_TABS.some((tab) => tab.id === value) ? (value as SettingsTab) : "widget";
}

/* One panel element, not five: a mounted panel fetches its own data, so only
   the selected one is in the DOM, and it is labelled by the selected tab.
   `Tabs` owns the ids, so the panel asks it for the one it is named by rather
   than spelling a second convention. */
export const SETTINGS_TABS_ID = "settings-tabs";
export const settingsTabId = (tab: SettingsTab) => tabIds(SETTINGS_TABS_ID, tab).tab;

/**
 * The strip is the den library's `Tabs`: roving focus so Tab reaches it once
 * at the selected tab, Home and End, the overflow scroll with its cut
 * shadows, and the one marker for "here" (canon §6, v9.1) gliding to the
 * chosen tab. None of that is written here any more.
 *
 * Activation is explicit rather than following focus, because a selection here
 * is a history entry and a fetch: arrowing across the strip with `auto` would
 * push six entries and leave Back pointing at tabs nobody asked for.
 */
export function SettingsTabs({ current, peopleInAdmin = false, updatesInAdmin = false, whatsapp = true }: {
  current: SettingsTab;
  /** Codefox Admin manages the people: what is left on this tab is which inboxes each person sees, so it says so. */
  peopleInAdmin?: boolean;
  /** Codefox Admin is connected, and runs the updates: no Updates tab here. */
  updatesInAdmin?: boolean;
  /** `COMMUNICATIONS_CONNECTORS` lists WhatsApp. It is off by default, and then the tab is not drawn. */
  whatsapp?: boolean;
}) {
  const router = useRouter();
  const items = SETTINGS_TABS.filter((tab) => !(tab.id === "updates" && updatesInAdmin) && !(tab.id === "whatsapp" && !whatsapp)).map((tab) => ({
    value: tab.id as string,
    label: tab.id === "staff" && peopleInAdmin ? INBOXES_TAB : tab.label,
  }));
  return (
    <Tabs
      flush
      id={SETTINGS_TABS_ID}
      label="Settings"
      value={current}
      activation="manual"
      items={items}
      onValueChange={(tab) => router.push(`/settings?tab=${tab}`, { scroll: false })}
    />
  );
}
