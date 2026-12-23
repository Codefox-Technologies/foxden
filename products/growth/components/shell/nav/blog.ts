import type { BreadcrumbItem } from "@/packages/brand/react/Frame";
import { HEAD } from "@/lib/brand/head";
import type { AreaNav, NavPage } from "./types";

const PAGES: NavPage[] = [
  { href: "/blog", label: "Blog", icon: "notebook-text" },
  { href: "/guides", label: "Guides", icon: "book-open" },
  { href: "/sites", label: "On your site", icon: "code-xml" },
];

const BLOG: BreadcrumbItem = { label: "Blog", href: "/blog" };

function postsAbout(pathname: string): string | null {
  if (pathname === "/blog") return "Blog: every post on your company's blog, its state and when it went out. New post starts a draft only your team sees; Blog settings is beside it. A change a tool asked for waits at the top.";
  if (/^\/blog\/[^/]+\/edit$/.test(pathname))
    return "The post editor: write the headline and the line under it, then the post itself; Enter on an empty last line starts a new text block. Add pictures and other blocks from the list, and see the post as a reader gets it on a desktop and a phone. Alt with the up and down arrows moves the chosen block; Ctrl or Cmd with Z undoes, and with S saves the draft. Saving never changes the live post.";
  if (/^\/blog\/(?!settings$)[^/]+$/.test(pathname))
    return "A blog post: what readers see, and the decisions on it. The preview shows the live post, its draft or any kept version, on a desktop or a phone. Publish puts the draft live now or at a time you choose; a scheduled post goes exactly as it was scheduled, after its checks pass again then. A post a tool asked to publish waits here for a person, who publishes that version or sends it back with a reason. Unpublish and Take off the schedule are always open.";
  if (pathname === "/blog/settings") return "Blog settings: the categories (drag one, or use Alt with the up and down arrows, to change the menu's order; at most 8 are in it, and a category's address stays while live posts are listed under it), then the blog's name, address, look, footer, what ends every post, its feed and search engines. Each part saves on its own. The address is a manager's to choose. A change a tool asked for waits at the top until a person releases it or sends it back.";
  return null;
}

function guidesAbout(pathname: string): string | null {
  if (/^\/guides\/[^/]+$/.test(pathname)) {
    return "A guide: its file, what people read where it is offered, what it asks, the newsletter box and how it is delivered, beside it as a visitor sees it. Requests lists who asked, whether their email went and how often they downloaded it (a link works for 30 days, at most 50 times), then where the guide is shown.";
  }
  if (pathname.startsWith("/guides")) return "Guides: a guide, a checklist or a price book people get by email when they give their address. The file stays in Documents; its newsletter comes with it, confirmed when they download it from the guide's email, or is asked separately.";
  return null;
}

function guidesCrumbs(pathname: string): BreadcrumbItem[] | null {
  if (/^\/guides\/[^/]+$/.test(pathname)) return [{ label: "Guides", href: "/guides" }, { label: "Guide" }];
  return null;
}

function sitesAbout(pathname: string): string | null {
  if (/^\/sites\/[^/]+$/.test(pathname)) {
    return "A website of yours: the one line to paste on its pages, the forms and guides it shows (each where its placeholder is), its one pop-up and when it opens, the addresses it answers on and its privacy notice, and how often each was drawn or opened and what came through it. A copy of the line on any other website draws nothing.";
  }
  if (pathname === "/sites") return `On your site: your sign-up forms and guides on your own website, from one line you paste into it. It sets no cookie and keeps nothing about your visitors. A person who can manage ${HEAD.place} adds a website and turns it on.`;
  return null;
}

function sitesCrumbs(pathname: string): BreadcrumbItem[] | null {
  if (/^\/sites\/[^/]+$/.test(pathname)) return [{ label: "On your site", href: "/sites" }, { label: "Site" }];
  return null;
}

export const blogNav: AreaNav = {
  pages: PAGES,
  settings: [],
  about: (pathname) => postsAbout(pathname) ?? guidesAbout(pathname) ?? sitesAbout(pathname) ?? null,
  crumbs(pathname) {
    if (pathname === "/blog/settings") return [BLOG, { label: "Settings" }];
    // The editor's head ends the trail in the post's own headline.
    if (/^\/blog\/[^/]+\/edit$/.test(pathname)) return [BLOG, { label: "Edit" }];
    if (/^\/blog\/[^/]+$/.test(pathname)) return [BLOG, { label: "Post" }];
    return guidesCrumbs(pathname) ?? sitesCrumbs(pathname);
  },
};
