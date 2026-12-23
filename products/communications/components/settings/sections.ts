import { SETTINGS_PAGE_NAMES, type SettingsInAdmin } from "@codefox/shared/access";
import type { IconName } from "@/packages/brand/react/icons";
import { settingsMenu, type SettingsMenuGroup, type SettingsMenuPage } from "@/packages/brand/react/settings-menu";
import { INBOXES_PAGE } from "./staff-roles";

// Settings has two pages: who may use Culpeo and which inboxes they see, and, while Culpeo runs alone, its updates.
// How customers reach the team, and what answers them, is set on Channels.

export type SettingsSection = "staff" | "updates";

const settingsHref = (id: SettingsSection): string => `/settings/${id}`;

/** The page Settings opens on; `/settings` itself is redirected there (next.config.ts). */
export const SETTINGS_HOME = settingsHref("staff");

/** What decides which pages this install draws, read on the server. */
export interface SettingsFacts {
  /** What Foxden Admin holds for this Culpeo (`settingsInAdmin()`). */
  inAdmin: SettingsInAdmin;
  /** Admin's page for the whole server while Admin is connected (`serverSetupUrl()`), else null. */
  serverUrl: string | null;
}

/**
 * The menu one person is shown, by the library's rules (`settingsMenu`). While Admin manages people, People is Admin's
 * page and its row leads there for the suite's Owner; what stays is which inboxes each person sees, so Culpeo's own page is then called
 * Inboxes. While Admin is connected, Company and Updates are Admin's too. Anyone who cannot manage Culpeo has no menu.
 */
export function settingsRows({ inAdmin, serverUrl, manage, opensAdmin, pathname }: SettingsFacts & {
  /** Whether this person can manage Culpeo. */
  manage: boolean;
  /** Whether this person is the suite's Owner, who can open Admin's console. */
  opensAdmin: boolean;
  /** The address open now. */
  pathname: string;
}): SettingsMenuGroup[] {
  const page = { group: "workspace", manage: true } as const;
  const pages: SettingsMenuPage[] = [
    inAdmin.people
      ? { ...page, id: "staff", href: settingsHref("staff"), label: INBOXES_PAGE, blurb: "Which inboxes each person sees." }
      : { ...page, id: "staff", href: settingsHref("staff"), label: SETTINGS_PAGE_NAMES.people, blurb: "Who can use Culpeo, and which inboxes each person sees." },
  ];
  // Admin's own pages, drawn only while Admin holds them.
  if (inAdmin.people) pages.push({ ...page, id: "people", href: inAdmin.people, label: SETTINGS_PAGE_NAMES.people, blurb: "Who can use Culpeo.", adminHolds: "people" });
  if (inAdmin.company) pages.push({ ...page, id: "company", href: inAdmin.company, label: SETTINGS_PAGE_NAMES.company, blurb: "The company's name and brand.", adminHolds: "company" });
  pages.push({ id: "updates", group: "server", manage: true, href: settingsHref("updates"), label: SETTINGS_PAGE_NAMES.updates, blurb: "Which version runs here, and how to move to a newer one.", alone: true });
  const current = pages.find((candidate) => candidate.href === pathname)?.id ?? null;
  return settingsMenu({ pages, manage, inAdmin, serverUrl, opensAdmin, current });
}

/** Each row's icon, by the page it leads to (the row's `data-page`). The Server row into Admin wears the server. */
export function settingsIcon(page: string, peopleInAdmin: boolean): IconName {
  if (page === "staff") return peopleInAdmin ? "inbox" : "users";
  if (page === "people") return "users";
  if (page === "company") return "building-2";
  return page === "updates" ? "refresh-cw" : "server";
}
