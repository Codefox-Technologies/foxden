import type { AreaNav } from "./types";

/**
 * The studio area's place in the shell (`./types.ts`): Studio is the last row of Make (`../rail.ts`), drawn with AI on
 * or off (it holds the material, the drafts and the brand voice either way, D14), and Studio on Settings' Workspace
 * part. What Help says is true with AI on or off, since Help cannot know which.
 */
export const studioNav: AreaNav = {
  pages: [{ href: "/studio", label: "Studio", icon: "notebook-pen" }],
  settings: [
    {
      id: "studio",
      group: "workspace",
      href: "/settings/studio",
      label: "Writing",
      blurb: "The brand voice the studio writes in.",
      row: "Brand voice, languages, post drafts.",
      manage: false,
      icon: "notebook-pen",
      crumb: "Writing",
    },
  ],
  about(pathname) {
    if (pathname === "/studio") return "Studio: write an email in your brand voice, your drafts, and the routines that draft by themselves. A draft is yours alone until you make it an email or a template, and the studio never sends anything.";
    if (/^\/studio\/drafts\/[^/]+$/.test(pathname)) return "A draft: the email as a reader gets it, its subject lines, what it read and why it says what it says. Make it an email or a template, or discard it.";
    if (pathname === "/settings/studio") return "Writing: the brand voice the team writes to, the languages your pages, posts and emails are written in, and the post drafts your blog and feeds make. The app's own screens stay as they are.";
    return null;
  },
  crumbs(pathname) {
    if (pathname === "/studio") return [{ label: "Studio" }];
    if (/^\/studio\/drafts\/[^/]+$/.test(pathname)) return [{ label: "Studio", href: "/studio" }, { label: "Draft" }];
    return null;
  },
};
