import { HEAD } from "@/lib/brand/head";
import type { AreaNav } from "./types";

export const reportsNav: AreaNav = {
  pages: [{ href: "/results/reports", label: "Reports", icon: "layout-dashboard" }],
  settings: [],
  about(pathname) {
    if (pathname === "/results/reports") return `Reports: saved questions over ${HEAD.place}'s own tables, the links that show results to anyone who has them, and the results mailed on a schedule.`;
    if (/^\/results\/reports\/mails\/[^/]+$/.test(pathname)) return "An email of results: what it holds, when it goes, who gets it, and what each time did.";
    if (/^\/results\/reports\/[^/]+$/.test(pathname)) return "A report: its question, its answer as a table and a chart, and who it goes to.";
    return null;
  },
  crumbs(pathname) {
    if (pathname === "/results/reports") return [{ label: "Results", href: "/results" }, { label: "Reports" }];
    if (/^\/results\/reports\/mails\/[^/]+$/.test(pathname)) return [{ label: "Results", href: "/results" }, { label: "Reports", href: "/results/reports" }, { label: "Email" }];
    if (/^\/results\/reports\/[^/]+$/.test(pathname)) return [{ label: "Results", href: "/results" }, { label: "Reports", href: "/results/reports" }, { label: pathname.endsWith("/new") ? "New report" : "Report" }];
    return null;
  },
};
