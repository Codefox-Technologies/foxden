import type { OptionalModule } from "@/config/env";

/**
 * Which of Fennec's pages people see: the list behind the sidebar, its
 * items' Hide for the team (Corwin) and the Ctrl/Cmd K palette.
 *
 * Two switches decide whether a page is shown. `DISABLED_MODULES` on the box
 * removes an optional module altogether (its routes 404, see `proxy.ts`); the
 * `pages_off` setting hides a page from people at runtime, from Settings or
 * `set_setting`, with nothing deleted and every background job and MCP tool
 * still running. The box wins: a page whose module is off stays off whatever
 * the setting says.
 *
 * Pure and client-safe, because the sidebar and the palette are client
 * components: no server import here, only the type.
 */
export const PAGES = [
  { key: "myWeek", href: "/", name: "Overview" },
  { key: "dashboard", href: "/dashboard", name: "Dashboard" },
  { key: "leads", href: "/leads", name: "Leads" },
  { key: "deals", href: "/deals", name: "Opportunities" },
  // Its routes sit under /deals, so it goes with Opportunities.
  { key: "winback", href: "/deals/win-back", name: "Win-Back Hub", module: "winBack", within: "deals" },
  { key: "contacts", href: "/contacts", name: "Contacts" },
  { key: "companies", href: "/companies", name: "Companies" },
  { key: "acquisition", href: "/acquisition", name: "Acquisition", module: "acquisition" },
  { key: "partnerLeads", href: "/partner-leads", name: "Partnership Leads", module: "partners" },
  { key: "partners", href: "/partners", name: "Partners", module: "partners" },
  { key: "tasks", href: "/tasks", name: "Tasks" },
  { key: "sequences", href: "/sequences", name: "Sequences", module: "sequences" },
  { key: "reports", href: "/reports", name: "Reports" },
] as const satisfies ReadonlyArray<{
  key: string;
  href: string;
  /** English, for the registry's sentences; screens use the `nav` catalogue. */
  name: string;
  module?: OptionalModule;
  within?: string;
}>;

export type PageKey = (typeof PAGES)[number]["key"];
export const PAGE_KEYS: readonly PageKey[] = PAGES.map((p) => p.key);

/** "My Week", "my_week", "win-back": capitals and separators do not count. */
const loose = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * "winback, Sequences" → ["winback", "sequences"], in the order given, once
 * each. A page key in any spelling, or its English name, is understood; Settings
 * and anything else is refused with the list.
 */
export function parsePagesOff(raw: unknown, refuse: (message: string) => never): PageKey[] {
  const parts = Array.isArray(raw) ? raw.map((v) => String(v)) : String(raw ?? "").split(",");
  const keys: PageKey[] = [];
  for (const part of parts) {
    const typed = part.trim();
    if (!typed) continue;
    const page = PAGES.find((p) => loose(p.key) === loose(typed) || loose(p.name) === loose(typed));
    if (!page) {
      if (loose(typed) === "settings") refuse("Settings cannot be switched off: it is where pages are switched back on.");
      refuse(`“${typed}” is not a page. Pages: ${PAGE_KEYS.join(", ")}.`);
    }
    if (!keys.includes(page.key)) keys.push(page.key);
  }
  return keys;
}

/**
 * Every page nobody sees: switched off in Settings, its module off on the box,
 * or inside a page that is (Win-Back Hub inside Opportunities).
 */
export function hiddenPages(pagesOff: readonly string[], enabledModules: readonly string[]): Set<PageKey> {
  const hidden = new Set<PageKey>();
  for (const page of PAGES) {
    const off =
      pagesOff.includes(page.key) ||
      ("module" in page && !enabledModules.includes(page.module)) ||
      ("within" in page && pagesOff.includes(page.within));
    if (off) hidden.add(page.key);
  }
  return hidden;
}

/** The page a link goes to, by its longest matching path; "/" only for itself. */
export function pageOfPath(href: string): PageKey | undefined {
  const path = href.split(/[?#]/)[0] ?? "";
  let best: (typeof PAGES)[number] | undefined;
  for (const page of PAGES) {
    const hit = page.href === "/" ? path === "/" : path === page.href || path.startsWith(`${page.href}/`);
    if (hit && (!best || page.href.length > best.href.length)) best = page;
  }
  return best?.key;
}

/** Where "/" sends people while My Week is off: the first page still on, else Settings. */
export function firstShownHref(hidden: ReadonlySet<string>): string {
  return PAGES.find((p) => !hidden.has(p.key))?.href ?? "/settings";
}

/**
 * A person's own sidebar (Corwin): the pages in the order they put
 * them, and the ones they hid, as `users.sidebar_layout` keeps it. Hiding is
 * theirs alone and only from the rail: the page still opens from its address
 * and the palette, and one the workspace switched off stays off.
 */
export type SidebarLayout = { order: PageKey[]; off: PageKey[] };

/**
 * `users.sidebar_layout` read back. Anything that is not a page (one removed
 * since) is dropped, so a stale row can never break the rail; NULL is the
 * usual sidebar.
 */
export function readSidebarLayout(raw: unknown): SidebarLayout {
  const { order, off } = (raw && typeof raw === "object" ? raw : {}) as { order?: unknown; off?: unknown };
  const keys = (list: unknown) =>
    Array.isArray(list) ? [...new Set(list.filter((k): k is PageKey => (PAGE_KEYS as readonly unknown[]).includes(k)))] : [];
  return { order: keys(order), off: keys(off) };
}

/**
 * One sidebar group's pages in the person's order. A page their order does not
 * name (added since they saved it) keeps its usual place in the group.
 */
export function inPersonalOrder<K extends string>(pages: readonly K[], order: readonly string[]): K[] {
  const ranked = pages.filter((k) => order.includes(k)).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  pages.forEach((k, i) => {
    if (!order.includes(k)) ranked.splice(i, 0, k);
  });
  return ranked;
}
