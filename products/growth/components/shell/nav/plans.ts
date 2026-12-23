import type { AreaNav } from "./types";

/** A plan is called a campaign on screen. A plan's page lights the Campaigns row. */
export const plansNav: AreaNav = {
  pages: [{ href: "/plans", label: "Campaigns", icon: "flag" }],
  settings: [],
  about(pathname) {
    if (pathname === "/plans") return "Campaigns: each launch in one place, with its goal, its days, what is in it and what it brought or helped. A campaign sends nothing: each thing in it goes out from its own page.";
    if (/^\/plans\/[^/]+$/.test(pathname)) return "A campaign: how far along its goal is, what is in it, and how it went. Adding a thing never sends it.";
    return null;
  },
  crumbs(pathname) {
    if (pathname === "/plans") return [{ label: "Campaigns" }];
    if (/^\/plans\/[^/]+$/.test(pathname)) return [{ label: "Campaigns", href: "/plans" }, { label: "Campaign" }];
    return null;
  },
};
