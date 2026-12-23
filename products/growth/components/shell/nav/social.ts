import type { AreaNav } from "./types";
import { HEAD } from "@/lib/brand/head";

/**
 * The social area's place in the shell (`./types.ts`): Calendar at the top of the rail, after Home (one calendar of
 * everything that goes out, on every channel), with Posts as its second tab: posts live in the calendar. Accounts is
 * not a tab: it is part of Settings (the rail lights Settings on it), and Posts' header, its empty state and the
 * Social networks settings page lead to it.
 */
export const socialNav: AreaNav = {
  pages: [
    { href: "/calendar", label: "Calendar", icon: "calendar-days" },
    { href: "/posts", label: "Posts", icon: "send" },
  ],
  settings: [],
  about(pathname) {
    if (pathname === "/calendar") {
      return "Calendar: everything that goes out, on every channel, by month, week or day, on your device's clock. Drag a post or a scheduled email to another day to move it (its time stays), or open it and use Move.";
    }
    if (pathname === "/social/accounts") {
      return `Accounts: where posts go. The company's accounts (connected by a person who can manage ${HEAD.place}) and your own (a post to one is only ever published by you), each with its state; reconnect, check or disconnect one from its menu. Its signature is added after the words of every post to it unless the post leaves it out.`;
    }
    if (/^\/posts\/[^/]+$/.test(pathname)) {
      return "A post: write it once and see, network by network, exactly what each account gets, its count the way that network counts, and what stops it. Give a network a version of its own where it needs one; every picture needs alt text.";
    }
    if (pathname === "/posts") return "Posts: every post, its state and what it did on each network, in that network's own words. What waits for a person comes first.";
    return null;
  },
  crumbs(pathname) {
    if (pathname === "/calendar") return [{ label: "Calendar" }];
    if (pathname === "/posts") return [{ label: "Posts" }];
    // Posts live in the calendar: a post's editor leads back there.
    if (pathname === "/posts/new") return [{ label: "Calendar", href: "/calendar" }, { label: "New post" }];
    if (/^\/posts\/[^/]+$/.test(pathname)) return [{ label: "Calendar", href: "/calendar" }, { label: "Posts", href: "/posts" }, { label: "Post" }];
    if (pathname === "/social/accounts") return [{ label: "Settings", href: "/settings/sending" }, { label: "Social accounts" }];
    return null;
  },
};
