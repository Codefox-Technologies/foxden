import type { OptionalModule } from "@/config/env";

/**
 * Client-safe: no server import here, only the type. `disabled_modules` removes an optional module
 * altogether; `pages_off` hides a page from people, with every background job and MCP tool still running.
 * The module wins.
 */
export const PAGES = [
  { key: "myWeek", href: "/", name: "Overview" },
  { key: "leads", href: "/leads", name: "Leads" },
  { key: "deals", href: "/deals", name: "Opportunities" },
  { key: "contacts", href: "/contacts", name: "Contacts" },
  { key: "companies", href: "/companies", name: "Companies" },
  { key: "partners", href: "/partners", name: "Partners", module: "partners" },
  { key: "tasks", href: "/tasks", name: "Tasks" },
  { key: "reports", href: "/reports", name: "Reports" },
] as const satisfies ReadonlyArray<{
  key: string;
  href: string;
  /** English, for the registry's sentences; screens use the `nav` catalogue. */
  name: string;
  module?: OptionalModule;
}>;

export type PageKey = (typeof PAGES)[number]["key"];
export const PAGE_KEYS: readonly PageKey[] = PAGES.map((p) => p.key);

/** "My Week", "my_week", "win-back": capitals and separators do not count. */
const loose = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

const RETIRED_PAGES: ReadonlySet<string> = new Set(["dashboard", "salesperformance", "winback", "winbackhub", "acquisition", "partnerleads", "partnershipleads", "sequences"]);

/**
 * In the order given, once each. A page key in any spelling, or its English name; Settings and anything
 * else is refused with the list.
 */
export function parsePagesOff(raw: unknown, refuse: (message: string) => never): PageKey[] {
  const parts: string[] = Array.isArray(raw) ? raw.map((v) => String(v)) : String(raw ?? "").split(",");
  const keys: PageKey[] = [];
  for (const part of parts) {
    const typed = part.trim();
    if (!typed) continue;
    const page = PAGES.find((p) => loose(p.key) === loose(typed) || loose(p.name) === loose(typed));
    // A page an earlier Fennec had, still named in what an install stored: read as nothing.
    if (!page && RETIRED_PAGES.has(loose(typed))) continue;
    if (!page) {
      if (loose(typed) === "settings") refuse("Settings cannot be switched off: it is where pages are switched back on.");
      refuse(`“${typed}” is not a page. Pages: ${PAGE_KEYS.join(", ")}.`);
    }
    if (!keys.includes(page.key)) keys.push(page.key);
  }
  return keys;
}

/** Switched off in Settings, or its module is. */
export function hiddenPages(pagesOff: readonly string[], enabledModules: readonly string[]): Set<PageKey> {
  const hidden = new Set<PageKey>();
  for (const page of PAGES) {
    const off =
      pagesOff.includes(page.key) ||
      ("module" in page && !enabledModules.includes(page.module));
    if (off) hidden.add(page.key);
  }
  return hidden;
}

/** By its longest matching path; "/" only for itself. */
export function pageOfPath(href: string): PageKey | undefined {
  // Partnership leads are Partners' second list, and a report is one of Reports'.
  const path = (href.split(/[?#]/)[0] ?? "").replace(/^\/partner-leads(?=\/|$)/, "/partners").replace(/^\/dashboard(?=\/|$)/, "/reports");
  let best: (typeof PAGES)[number] | undefined;
  for (const page of PAGES) {
    const hit = page.href === "/" ? path === "/" : path === page.href || path.startsWith(`${page.href}/`);
    if (hit && (!best || page.href.length > best.href.length)) best = page;
  }
  return best?.key;
}

/** Where "/" sends people while My Week is off; Settings when no page is on. */
export function firstShownHref(hidden: ReadonlySet<string>): string {
  return PAGES.find((p) => !hidden.has(p.key))?.href ?? "/settings";
}

/**
 * Hiding is theirs alone and only from the rail: the page still opens from its address, and one the
 * workspace switched off stays off.
 */
export type SidebarLayout = { order: PageKey[]; off: PageKey[] };

/**
 * Anything that is not a page is dropped, so a stale row can never break the rail; NULL is the usual
 * sidebar.
 */
export function readSidebarLayout(raw: unknown): SidebarLayout {
  const { order, off } = (raw && typeof raw === "object" ? raw : {}) as { order?: unknown; off?: unknown };
  const keys = (list: unknown) =>
    Array.isArray(list) ? [...new Set(list.filter((k): k is PageKey => (PAGE_KEYS as readonly unknown[]).includes(k)))] : [];
  return { order: keys(order), off: keys(off) };
}

/** A page their order does not name keeps its usual place in the group. */
export function inPersonalOrder<K extends string>(pages: readonly K[], order: readonly string[]): K[] {
  const ranked = pages.filter((k) => order.includes(k)).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  pages.forEach((k, i) => {
    if (!order.includes(k)) ranked.splice(i, 0, k);
  });
  return ranked;
}
