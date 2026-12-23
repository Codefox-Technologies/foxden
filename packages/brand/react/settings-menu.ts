import type { ReactNode } from 'react';
import { SETTINGS_GROUPS, type SettingsGroupId, type SettingsInAdmin } from '../../shared/src/access/ia';
import type { SettingsNavGroup, SettingsNavItem } from './Layouts';

/**
 * The suite's rules for a product's settings menu: every product lists its pages, and this decides which a person
 * is shown and where each row leads.
 * - The parts are You, Workspace and Server, in that order, with a product's own `shelves` between the last two;
 * an empty one is not drawn.
 * - A `manage` page is drawn only for the people who manage the product.
 * - A setting has one home: while Admin holds a page (`adminHolds`), the row leads there. People and Company are
 * drawn only for someone who can open Admin's console (`opensAdmin`), or the row would end on a refusal.
 * - A page the server owns while the product runs alone (`alone`) gives way, once connected, to one row leading to
 * Admin's page for the whole server (`serverUrl`), for people who manage the product and can open Admin.
 * - A page that opens from another (`under`) has no row of its own: the page it opens from is marked.
 */

/** Which of Admin's pages holds a page while Admin is connected. */
export type SettingsHeldBy = keyof SettingsInAdmin | 'profile';

/** One page of a product's settings. */
export interface SettingsMenuPage {
  /** The page's id, unique in the product. */
  id: string;
  /** Its part (`you`, `workspace`, `server`) or one of the product's own shelves. */
  group: SettingsGroupId | (string & {});
  /** Its address in the product. */
  href: string;
  /** Its name in the menu; the suite's for a page every product has (`SETTINGS_PAGE_NAMES`). */
  label: string;
  /** One line on what it is for: the row's tooltip. */
  blurb: string;
  /** Its mark beside the name. */
  icon?: ReactNode;
  /** Only for the people who manage the product. */
  manage?: boolean;
  /** Only while the product runs alone: connected, Admin's Server page holds it for every product. */
  alone?: boolean;
  /** The page of Admin's that holds it while connected (People, Company, a person's profile). */
  adminHolds?: SettingsHeldBy;
  /** The id of the page it opens from: no row of its own, and that page is marked while it is open. */
  under?: string;
}

/** A row of the menu: the library's settings nav item, with the page it came from. */
export interface SettingsMenuItem extends SettingsNavItem {
  /** The page's id, on the link as `data-page`; `server` for the row that leads to Admin's Server page. */
  'data-page': string;
}

/** A part or shelf of the menu, with only the rows this person is shown. */
export interface SettingsMenuGroup extends SettingsNavGroup {
  /** The part's or shelf's id. */
  id: string;
  items: SettingsMenuItem[];
}

/** The words of a row that leads to Admin, for a page Admin holds for every product. */
export const IN_ADMIN_BLURB = 'Managed in Foxden Admin, for every app.';

/** The words of a person's own row while Admin keeps their profile. */
export const PROFILE_BLURB = 'Your name and photo, for every app.';

/** The words of the Server row into Admin: short enough for one line on a phone. Admin's page says the rest
 *  (`SERVER_SETUP_COPY`, the note a product's Server part draws). */
export const SERVER_ROW_BLURB = 'Sign-in, email and AI, for every app.';

export interface SettingsMenuOptions {
  /** Every page of the product's settings, in the order they are drawn within a part. */
  pages: readonly SettingsMenuPage[];
  /** Whether this person manages the product. */
  manage: boolean;
  /** Where Admin holds People and Company while connected (`settingsInAdmin()`), null for each the product keeps. */
  inAdmin: SettingsInAdmin;
  /** Admin's page for the whole server while connected (`serverSetupUrl()`), else null. */
  serverUrl: string | null;
  /** Admin's profile page while connected, else null. */
  profileUrl?: string | null;
  /** Whether this person is the suite's Owner (`accountFace().owner`), who is offered People, Company and the Server
   *  row into Admin's console. Required: none is offered by default. */
  opensAdmin: boolean;
  /** The product's own shelves between Workspace and Server, in order, with their names. */
  shelves?: readonly { id: string; label: string }[];
  /** The page open now (or the one it opens from), marked in the menu. */
  current?: string | null;
  /** The mark of the Server row that leads to Admin. */
  serverIcon?: ReactNode;
}

/** The menu one person is shown: the parts and shelves in order, each with its rows, and none empty. */
export function settingsMenu({ pages, manage, inAdmin, serverUrl, profileUrl = null, opensAdmin, shelves = [], current = null, serverIcon }: SettingsMenuOptions): SettingsMenuGroup[] {
  const [you, workspace, server] = SETTINGS_GROUPS;
  const order = [you, workspace, ...shelves, server];
  const held: Record<SettingsHeldBy, string | null> = { people: inAdmin.people, company: inAdmin.company, profile: profileUrl };
  const open = pages.find((page) => page.id === current);
  const marked = open?.under ?? current;
  const items: (SettingsMenuItem & { group: string })[] = [];
  for (const page of pages) {
    if (page.under) continue;
    if (page.manage && !manage) continue;
    if (page.alone && serverUrl) continue;
    const admin = page.adminHolds ? held[page.adminHolds] : null;
    // A person's own profile is theirs to open; Admin's People and Company are an Owner's.
    if (admin && page.adminHolds !== 'profile' && !opensAdmin) continue;
    items.push({ 'data-page': page.id, group: page.group, href: admin ?? page.href, label: page.label, title: admin ? (page.adminHolds === 'profile' ? PROFILE_BLURB : IN_ADMIN_BLURB) : page.blurb, icon: page.icon, inAdmin: admin !== null, current: admin === null && page.id === marked });
  }
  if (manage && serverUrl && opensAdmin) items.push({ 'data-page': 'server', group: server.id, href: serverUrl, label: server.label, title: SERVER_ROW_BLURB, icon: serverIcon, inAdmin: true });
  return order
    .map((part) => ({ id: part.id, group: part.label, items: items.filter((item) => item.group === part.id).map(({ group: _group, ...item }) => item) }))
    .filter((group) => group.items.length > 0);
}
