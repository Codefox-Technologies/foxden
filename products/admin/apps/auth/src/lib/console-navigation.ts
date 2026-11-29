import type { IconName } from "@brand/react/icons";
import { settingsGroupLabel } from "@codefox/shared/access/ia.ts";

/**
 * The console's shape (product owner): Home, then two groups under the same two words every product's
 * settings use. Workspace is the company's side (who is in it, how they get in, what AI and assistants may do).
 * Server is the machine's side (what is installed, what the products share, backups, the system itself).
 *
 * A sidebar row is one page. There are no tab strips: an area's page holds short sections, and anything long opens
 * as a page of its own with a way back to its area (a person, a product's AI limits, the full log of calls).
 */
export type Area = "home" | "people" | "company" | "signin" | "ai" | "assistants" | "activity" | "products" | "connections" | "backups" | "system";

/** The two groups of the sidebar, named as every product's settings name them. */
export type AreaGroup = "workspace" | "server";
export const AREA_GROUPS: readonly { id: AreaGroup; label: string }[] = [
  { id: "workspace", label: settingsGroupLabel("workspace") },
  { id: "server", label: settingsGroupLabel("server") },
];

/** The sidebar, in order. A row with no group stands above them. */
export const AREAS: readonly { id: Area; label: string; href: string; icon: IconName; group?: AreaGroup }[] = [
  { id: "home", label: "Home", href: "/", icon: "layout" },
  { id: "people", label: "People", href: "/people", icon: "users", group: "workspace" },
  { id: "company", label: "Company", href: "/settings/company", icon: "building", group: "workspace" },
  { id: "signin", label: "Sign-in", href: "/settings/sign-in", icon: "log-in", group: "workspace" },
  { id: "ai", label: "AI", href: "/usage", icon: "sparkles", group: "workspace" },
  { id: "assistants", label: "Assistants", href: "/assistants", icon: "bot", group: "workspace" },
  { id: "activity", label: "Activity", href: "/audit", icon: "activity", group: "workspace" },
  { id: "products", label: "Products", href: "/products", icon: "package", group: "server" },
  { id: "connections", label: "Connections", href: "/server/connections", icon: "plug", group: "server" },
  { id: "backups", label: "Backups", href: "/server/backups", icon: "archive", group: "server" },
  { id: "system", label: "System", href: "/server/system", icon: "server", group: "server" },
];

/**
 * Every page, for the palette and the trail. An area's own page is the one at its sidebar address; every other page
 * of the area is opened from it and leads back to it.
 */
export const CONSOLE_PAGES: readonly { href: string; label: string; icon: IconName; area: Area }[] = [
  { href: "/", label: "Home", icon: "layout", area: "home" },
  { href: "/people", label: "People", icon: "users", area: "people" },
  { href: "/invitations", label: "Invitations", icon: "user-plus", area: "people" },
  { href: "/directory", label: "Company directory", icon: "refresh", area: "people" },
  { href: "/settings/company", label: "Company", icon: "building", area: "company" },
  { href: "/settings/sign-in", label: "Sign-in", icon: "log-in", area: "signin" },
  { href: "/usage", label: "AI", icon: "sparkles", area: "ai" },
  { href: "/settings/models", label: "AI limits and models", icon: "sliders-horizontal", area: "ai" },
  { href: "/assistants", label: "Assistants", icon: "bot", area: "assistants" },
  { href: "/mcp/activity", label: "Assistant calls", icon: "activity", area: "assistants" },
  { href: "/mcp/failures", label: "Failed assistant calls", icon: "alert", area: "assistants" },
  { href: "/mcp/controls", label: "Assistant rules", icon: "shield", area: "assistants" },
  { href: "/mcp/scheduled", label: "Scheduled actions", icon: "calendar", area: "assistants" },
  { href: "/events", label: "Events", icon: "webhook", area: "assistants" },
  { href: "/audit", label: "Activity", icon: "activity", area: "activity" },
  { href: "/products", label: "Products", icon: "package", area: "products" },
  // Whether each product has heard the latest changes to who may use it: a product's state, so beside the products.
  { href: "/feed", label: "Access changes", icon: "refresh", area: "products" },
  { href: "/server/connections", label: "Connections", icon: "plug", area: "connections" },
  { href: "/server/backups", label: "Backups", icon: "archive", area: "backups" },
  { href: "/server/system", label: "System", icon: "server", area: "system" },
  { href: "/cli-access", label: "Command line install codes", icon: "code", area: "system" },
];

/** The page a path belongs to: itself, or the page it sits under (`/people/idt_1` is People's). */
export function pageOf(pathname: string): (typeof CONSOLE_PAGES)[number] {
  const under = CONSOLE_PAGES.filter((page) => page.href === pathname || (page.href !== "/" && pathname.startsWith(`${page.href}/`)));
  return under.sort((a, b) => b.href.length - a.href.length)[0] ?? CONSOLE_PAGES[0]!;
}

/** The way back from a page that is not its area's own: the area's page and its name. Null on an area's own page. */
export function backOf(pathname: string): { href: string; label: string } | null {
  const page = pageOf(pathname);
  const area = AREAS.find((row) => row.id === page.area)!;
  return page.href === area.href && pathname === page.href ? null : { href: area.href, label: area.label };
}
