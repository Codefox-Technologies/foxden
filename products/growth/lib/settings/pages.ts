import { SETTINGS_GROUPS, SETTINGS_PAGE_NAMES, type SettingsGroupId, type SettingsInAdmin } from "@codefox/shared/access/ia.ts";
import { settingsMenu as menuOf, type SettingsHeldBy } from "@/packages/brand/react/settings-menu";
import type { IconName } from "@/packages/brand/react/icons";
import { feedbackNav } from "@/components/shell/nav/feedback";
import { journeysNav } from "@/components/shell/nav/journeys";
import { pagesNav } from "@/components/shell/nav/pages";
import { socialNav } from "@/components/shell/nav/social";
import { studioNav } from "@/components/shell/nav/studio";
import { listeningNav } from "@/components/shell/nav/listening";
import { revenueNav } from "@/components/shell/nav/revenue";
import { blogNav } from "@/components/shell/nav/blog";
import { paidNav } from "@/components/shell/nav/paid";
import { emailsNav } from "@/components/shell/nav/emails";
import { deliveryNav } from "@/components/shell/nav/delivery";
import { scoringNav } from "@/components/shell/nav/scoring";
import { outboundNav } from "@/components/shell/nav/outbound";
import type { AreaSettingsRow } from "@/components/shell/nav/types";
import { HEAD } from "@/lib/brand/head";

/**
 * Settings' pages, once: which part each belongs to, what it is called, the one line that says its job, and who is
 * shown it. The side list and each page's own heading read this, so they cannot disagree. The parts and
 * their order are the suite's (`SETTINGS_GROUPS`: You, Workspace, Server), and so are the names of the pages every
 * product has (`SETTINGS_PAGE_NAMES`). A part with nothing in it for the viewer is not drawn.
 *
 * A setting has one home. While Foxden Admin is connected:
 * - Account (You) leads to Admin's profile, where a person's name and photo are kept for every product;
 * - People and Company lead to Admin's pages (`SettingsInAdmin`), drawn only for someone who can open Admin;
 * - Updates leaves the menu: Admin updates and restarts every product, and the Server part's row to Admin says so.
 * The Activity log is Growth's own record and stays, connected or not. The mail service on Sending stays too: connected,
 * it shows what Admin set, read only, as "Set in Admin", with no control.
 *
 * Release 2's areas add their own pages from their nav modules (`components/shell/nav/<area>.ts`), each with its part,
 * its mark and its crumb; this file places them (Workspace after Sending, Server before Updates) and never changes
 * for them. Client-safe: the shell reads a page's crumb from here.
 */
type ReleaseOnePageId = "account" | "people" | "company" | "sending" | "privacy" | "connections" | "updates" | "activity" | "server";
export type SettingsPageId = ReleaseOnePageId | (string & {});

export interface SettingsPage {
  id: SettingsPageId;
  group: SettingsGroupId;
  href: string;
  label: string;
  /** One line: what the page is for, at the head of the page. */
  blurb: string;
  /** Its row's tooltip in the side list: a few words. */
  row: string;
  /** Only for people who can manage Growth. */
  manage: boolean;
  /** Only while Growth runs alone: connected, Admin's Server page holds it for every product. */
  alone?: boolean;
  /** Only while Foxden Admin holds it: running alone there is no page (the company's name is on Sending). */
  inAdminOnly?: boolean;
  /** Its mark in the side list. */
  icon: IconName;
  /** Its name in the trail above it. */
  crumb: string;
}

/** Each area's pages, in the order they are drawn within a part. */
const areaPages = (group: SettingsGroupId): SettingsPage[] =>
  [studioNav, pagesNav, socialNav, journeysNav, feedbackNav, listeningNav, revenueNav, blogNav, paidNav, emailsNav, deliveryNav, scoringNav, outboundNav].flatMap((nav) =>
    nav.settings.filter((row: AreaSettingsRow) => row.group === group),
  );

const PAGES: readonly SettingsPage[] = [
  { id: "account", group: "you", href: "/settings/sending", label: "Account", blurb: "Your name and photo.", row: "Your name and photo.", manage: false, inAdminOnly: true, icon: "user-round", crumb: "Account" },
  ...areaPages("you"),
  { id: "people", group: "workspace", href: "/settings/people", label: SETTINGS_PAGE_NAMES.people, blurb: "Who can sign in, and what they can do.", row: "Who can sign in, and what they can do.", manage: true, icon: "users", crumb: "People" },
  { id: "company", group: "workspace", href: "/settings/sending#company", label: SETTINGS_PAGE_NAMES.company, blurb: "Your company's name and address.", row: "Your company's name and address.", manage: true, inAdminOnly: true, icon: "building-2", crumb: "Company" },
  { id: "sending", group: "workspace", href: "/settings/sending", label: "Sending", blurb: "Who your mail comes from, the domains and services that carry it, and how much goes out a day.", row: "Senders, domains, services, limits.", manage: false, icon: "at-sign", crumb: "Sending" },
  ...areaPages("workspace"),
  // One page for what the law asks of a company (POPIA, the GDPR): the hold over assistants, a person's data, keeping, ads.
  { id: "privacy", group: "workspace", href: "/settings/privacy", label: "Privacy", blurb: "What waits for a person, one person's data, how long it is kept, and who may be sent to an ad platform.", row: "Assistants, a person's data, keeping.", manage: false, icon: "shield-check", crumb: "Privacy" },
  // Everything outside it that is joined to it. Everyone sees the places it posts to; the keys and the link are a manager's.
  { id: "connections", group: "server", href: "/settings/connections", label: "Connections", blurb: `What ${HEAD.name} posts to and is joined to.`, row: "Slack, posting, ad platforms, Fennec.", manage: false, icon: "link-2", crumb: "Connections" },
  ...areaPages("server"),
  { id: "updates", group: "server", href: "/settings/updates", label: SETTINGS_PAGE_NAMES.updates, blurb: "The version running, and moving to a newer one.", row: "The version running, and updates.", manage: true, alone: true, icon: "refresh-cw", crumb: "Updates" },
  { id: "activity", group: "server", href: "/settings/activity", label: SETTINGS_PAGE_NAMES.activity, blurb: `What changed in ${HEAD.name}, who changed it, and when.`, row: "What changed, who changed it, when.", manage: true, icon: "activity", crumb: "Activity log" },
];

/** Every page of Settings, in order: release 1's and the areas'. */
export const SETTINGS_PAGES: readonly SettingsPage[] = PAGES;

/** A page's name in the trail, by the id in its address (`/settings/<id>`), or null for one Growth does not have. */
export function settingsCrumb(id: string): string | null {
  return PAGES.find((page) => page.id === id)?.crumb ?? null;
}

/** One page's facts, by id. */
export function settingsPage(id: SettingsPageId): SettingsPage {
  return PAGES.find((page) => page.id === id)!;
}

export interface SettingsMenuRow {
  id: SettingsPageId;
  href: string;
  label: string;
  blurb: string;
  icon: IconName;
  /** The row leads out of Growth, to Foxden Admin. */
  inAdmin: boolean;
}

export interface SettingsMenuGroup {
  id: SettingsGroupId;
  label: string;
  blurb: string;
  rows: SettingsMenuRow[];
}

/** Which of Admin's pages holds a page while connected: People and Company, and a person's own profile. */
const HELD_BY: Partial<Record<SettingsPageId, SettingsHeldBy>> = { account: "profile", people: "people", company: "company" };

/**
 * The menu one person is shown, by the library's rules (`settingsMenu`, the suite's three parts, none empty, what
 * Admin holds leading there): `serverUrl` is Admin's page for the whole server and `profileUrl` Admin's profile page,
 * each null while Growth runs alone. A row into Admin's console (People, Company, Server) is drawn only for someone
 * who can open it (`opensAdmin`, the suite's Owner); the profile is every person's own and is drawn for all.
 */
export function settingsMenu({ manage, inAdmin, serverUrl, profileUrl, opensAdmin }: {
  manage: boolean;
  inAdmin: SettingsInAdmin;
  serverUrl: string | null;
  profileUrl: string | null;
  opensAdmin: boolean;
}): SettingsMenuGroup[] {
  const held: Record<SettingsHeldBy, string | null> = { people: inAdmin.people, company: inAdmin.company, profile: profileUrl };
  const pages = PAGES.filter((page) => !page.inAdminOnly || held[HELD_BY[page.id]!]).map((page) => ({
    ...page,
    blurb: page.row,
    adminHolds: HELD_BY[page.id],
  }));
  // People into Admin stays the Owner's here, as it was: every row into Admin's console is.
  return menuOf({ pages, manage, inAdmin, serverUrl, profileUrl, opensAdmin }).map((group) => {
    const part = SETTINGS_GROUPS.find((g) => g.id === group.id)!;
    return {
      id: part.id,
      label: part.label,
      blurb: part.blurb,
      rows: group.items.map((item) => {
        const id = item["data-page"];
        return { id, href: item.href, label: item.label, blurb: item.title ?? "", icon: id === "server" ? "server" : settingsPage(id).icon, inAdmin: item.inAdmin === true };
      }),
    };
  });
}
