import type { BreadcrumbItem } from "@/packages/brand/react/Frame";
import type { AreaNav, AreaSettingsRow, NavPage } from "./types";
import { HEAD } from "@/lib/brand/head";

/**
 * The revenue area's place in the shell (`./types.ts`): Results' first two tabs (`../rail.ts`), the page itself and
 * Website. Site tracking in Settings, Workspace: everyone reads it, a manager changes it. Help and the trail for its
 * screens.
 */
const PAGES: NavPage[] = [
  { href: "/results", label: "Results", icon: "chart-column" },
  { href: "/results/website", label: "Website", icon: "globe" },
];

const SETTINGS: AreaSettingsRow[] = [
  {
    id: "tracking",
    group: "workspace",
    href: "/settings/tracking",
    label: "Websites",
    blurb: `The websites of your own whose visits are counted here, and who is asked first.`,
    row: "Visits, who is asked, web addresses.",
    manage: false,
    icon: "mouse-pointer-click",
    crumb: "Websites",
  },
];

const TRACKING: BreadcrumbItem = { label: "Websites", href: "/settings/tracking" };

export const revenueNav: AreaNav = {
  pages: PAGES,
  settings: SETTINGS,
  about(pathname) {
    if (pathname === "/results") {
      return "Results: what marketing brought, by channel with what each cost, each won deal with the path that led to it (open one in Customers), and the pieces that brought them; then your latest sends, posts and how your audience grows. Credit is a model, not a fact.";
    }
    if (pathname === "/results/website") {
      return `Website: how many people visit your own website, from where, which pages, and sign-ups per 100 visits, for every site, one site or ${HEAD.place}'s own pages, from today to the last 12 months. Visits are arrivals from elsewhere; nobody is told apart unless their browser is remembered (from the first page where visitors are told, after a yes where they are asked).`;
    }
    if (pathname === "/settings/tracking") {
      return `Websites: the websites of your own whose visits are counted here, each off, counting, or counting and remembering (told visitors from the first page, the rest after a yes); who is asked first, by the visitor's time zone; what visitors read; the web addresses of your own your pages and links live at; and who sees revenue. A change an assistant asks for that collects more waits for a manager.`;
    }
    if (/^\/settings\/tracking\/[^/]+$/.test(pathname)) {
      return "A tracked site: its addresses and mode, how it reaches the site through your one line, the Privacy choices link, and whether it is heard from. Turning it off is never held.";
    }
    return null;
  },
  crumbs(pathname) {
    if (/^\/settings\/tracking\/[^/]+$/.test(pathname)) return [{ label: "Settings", href: "/settings/sending" }, TRACKING, { label: "Site" }];
    return null;
  },
};
