import type { BreadcrumbItem } from "@/packages/brand/react/Frame";
import type { AreaNav } from "./types";

/**
 * The pages area's place in the shell (`./types.ts`): Pages is the first tab of Pages and forms, with Forms and Short
 * links beside it (`../rail.ts`). Help and the trail for its screens.
 */

const PAGES: BreadcrumbItem = { label: "Pages", href: "/pages" };

export const pagesNav: AreaNav = {
  pages: [
    { href: "/pages", label: "Pages", icon: "globe" },
    { href: "/links", label: "Short links", icon: "link" },
  ],
  settings: [],
  about(pathname) {
    if (/^\/pages\/[^/]+\/edit$/.test(pathname)) {
      return "The page editor: add blocks from the list, write in place, and see the page as a visitor gets it on a desktop and a phone. Alt with the up and down arrows moves the chosen block; Ctrl or Cmd with Z undoes, and with S saves the draft. Saving never changes the live page.";
    }
    if (/^\/pages\/[^/]+$/.test(pathname)) return "A page: whether it is live and where, a copy of it as a visitor sees it, how it is doing, its versions and the card it unfurls as where its link is shared.";
    if (pathname === "/links") return "Short links: short addresses that count clicks and send people on, for a flyer, a post or a QR code. Each goes to one of your pages or an https address; what a tool asks to turn on waits for you.";
    if (/^\/links\/[^/]+$/.test(pathname)) return "A short link: where it sends people, its clicks by day, and turning it on or off. Where a live link goes never changes: turn it off first. Clicks count with nothing kept about who clicked.";
    if (pathname === "/pages") return "Pages: landing pages of your own, in your company's look, with a sign-up form that makes subscribers. Make one from a starter, edit it, and publish it when it is ready.";
    return null;
  },
  crumbs(pathname) {
    if (pathname === "/links") return [PAGES, { label: "Short links" }];
    if (/^\/links\/[^/]+$/.test(pathname)) return [PAGES, { label: "Short links", href: "/links" }, { label: "Short link" }];
    // The editor's head ends the trail in the page's own name, which leads to its record: Pages, then the page.
    if (/^\/pages\/[^/]+\/edit$/.test(pathname)) return [PAGES, { label: "Edit" }];
    if (/^\/pages\/[^/]+$/.test(pathname)) return [PAGES, { label: "Page" }];
    return null;
  },
};
