import type { Role } from "@codefox/shared/access";

export type DestinationKey = "inbox" | "overview" | "people" | "knowledge" | "channels" | "settings" | "about";

export type Destination = { key: DestinationKey; href: string; label: string; active: boolean };

/* Where Settings lives. It was `/settings/widget` while each section was its
   own route; the sections are tabs on one screen now, and a tab is a query,
   not a path. */
export const SETTINGS_HREF = "/settings";
export const SIGN_OUT_ACTION = "/api/auth/logout";

function within(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * The rail's destinations for this viewer. Settings is admin-only, and it
 * lights for every page under `/settings`, not only the widget page it opens.
 *
 * Chat channels were a Settings tab until now, which put the one screen that
 * says how a customer reaches you behind an admin-only destination: a member
 * could not find the address to share. Channels is its own destination and
 * every viewer sees it — the list and its addresses are already in each
 * viewer's workspace payload — while creating, renaming and closing stay
 * admin-only, in the screen and in `/api/inboxes`.
 */
export function destinations(role: Role, pathname: string): Destination[] {
  const all: Omit<Destination, "active">[] = [
    { key: "inbox", href: "/inbox", label: "Inbox" },
    { key: "overview", href: "/overview", label: "Overview" },
    { key: "people", href: "/people", label: "People" },
    { key: "knowledge", href: "/knowledge", label: "Knowledge" },
    { key: "channels", href: "/channels", label: "Channels" },
    ...(role === "admin" ? [{ key: "settings" as const, href: SETTINGS_HREF, label: "Settings" }] : []),
    { key: "about", href: "/about", label: "About" },
  ];
  return all.map((d) => ({
    ...d,
    active: within(pathname, d.key === "settings" ? "/settings" : d.href),
  }));
}

/** The product's own name for the current screen, for a bug report's `route`. */
export function screenName(role: Role, pathname: string): string | null {
  return destinations(role, pathname).find((d) => d.active)?.label ?? null;
}
