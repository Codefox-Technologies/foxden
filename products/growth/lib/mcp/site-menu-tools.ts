import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import type { SiteMenuItem } from "@/lib/db/schema";
import { publishSiteMenu, setSiteMenu, siteMenuView, unpublishSiteMenu, type SiteMenuView } from "@/lib/pages/menus";
import { answer, CHANGE, confirmProp, READ, refuse, SEND, type Tool } from "./kit";

/** `domain_id` left out is Growth's own address. Publishing asks while the hold is on; taking it off is never held. */

const DOMAIN_ID = { type: ["string", "null"], description: "One of your own addresses (list_page_domains); your pages' own address when left out or own" } as const;

const itemOut = (i: SiteMenuItem, pages: SiteMenuView["pages"]) =>
  i.kind === "page" ? { page_id: i.pageId, label: i.label, page_live: pages.find((p) => p.id === i.pageId)?.live ?? false } : { href: i.href, label: i.label };

const menuOut = (v: SiteMenuView) => ({
  domain_id: v.address.domainId,
  host: v.address.host,
  items: v.items.map((i) => itemOut(i, v.pages)),
  live_items: v.live.map((i) => itemOut(i, v.pages)),
  changed_since_live: v.changed,
  pages: v.pages.map((p) => ({ page_id: p.id, name: p.name, slug: p.slug, is_home: p.isHome, live: p.live })),
  waiting: v.ask ? { items: v.ask.items.map((i) => itemOut(i, v.pages)), asked_at: v.ask.at.toISOString(), asked_by: v.ask.by ? { name: v.ask.by.name, agent: v.ask.by.agent } : null, note: v.ask.note } : null,
  fingerprint: v.fingerprint,
});

const getSiteMenu: Tool = {
  def: {
    name: "get_site_menu",
    title: "Get a site's menu",
    description:
      "Read the menu a menu block draws on the pages of one address: its draft items and its live ones (each a page with " +
      "whether it is live now, or an https link, with its label), the address's pages, an ask waiting for a person, and " +
      "the fingerprint publish_site_menu may carry. A page that is not live is left out of what visitors see. Changes nothing.",
    inputSchema: { type: "object", properties: { domain_id: DOMAIN_ID } },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const v = await siteMenuView(getDb(), args.domain_id);
    if (isRefused(v)) return refuse(v.error);
    return answer(menuOut(v));
  },
};

const setSiteMenuTool: Tool = {
  def: {
    name: "set_site_menu",
    title: "Change a site's menu draft",
    description:
      "Replace the draft of an address's menu with a list, in order: at most 12 items, each { page_id, label } for a page " +
      "of that address (label defaults to its name) or { href, label } for an https link, labels at most 60 characters. " +
      "Flat: no item holds others. Nothing public changes: publish_site_menu does that. Returns the menu as get_site_menu does.",
    inputSchema: {
      type: "object",
      properties: { domain_id: DOMAIN_ID, items: { type: "array", maxItems: 12, items: { type: "object" }, description: "The menu's items, in order" } },
      required: ["items"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const v = await setSiteMenu(getDb(), ctx.user, args.domain_id, args.items);
    if (isRefused(v)) return refuse(v.error);
    return answer(menuOut(v));
  },
};

const publishSiteMenuTool: Tool = {
  def: {
    name: "publish_site_menu",
    title: "Publish a site's menu",
    description:
      "Ask for an address's menu draft to go live, where every menu block at that address draws it. While the workspace's " +
      "hold is on every call asks: the list is kept as it is now and waits for a person, who publishes exactly it or sends " +
      "it back on the Menu screen. With the hold off it goes live at once. An empty draft takes the menu off, never held. " +
      "domain_id is one of your addresses, or own for your pages' own address; pass confirm equal to it. With fingerprint " +
      "(from get_site_menu), refused if the menu changed since. Returns { outcome: published, asked or taken_off, menu }.",
    inputSchema: {
      type: "object",
      properties: {
        domain_id: { type: "string", description: "One of your own addresses (list_page_domains), or own for your pages' own address" },
        note: { type: "string", maxLength: 500, description: "Why it should go live, for the person who decides" },
        fingerprint: { type: "string", description: "Optional: the fingerprint get_site_menu answered" },
        ...confirmProp("domain_id"),
      },
      required: ["domain_id", "confirm"],
    },
    annotations: SEND,
    confirm: { arg: "domain_id" },
  },
  handler: async (ctx, args) => {
    // "own" names the pages' own address (or domain_id left out, where it may be).
    const done = await publishSiteMenu(getDb(), ctx.user, args.domain_id, { via: "tool", note: args.note, fingerprint: args.fingerprint });
    if (isRefused(done)) return refuse(done.error);
    return answer({ outcome: done.outcome, menu: menuOut(done.view) });
  },
};

const unpublishSiteMenuTool: Tool = {
  def: {
    name: "unpublish_site_menu",
    title: "Take a site's menu off",
    description:
      "Take an address's menu off its pages: every menu block there draws nothing until it is published again. Never held: " +
      "taking something down is always open. The draft stays. Returns the menu as get_site_menu does.",
    inputSchema: { type: "object", properties: { domain_id: DOMAIN_ID } },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const v = await unpublishSiteMenu(getDb(), ctx.user, args.domain_id);
    if (isRefused(v)) return refuse(v.error);
    return answer(menuOut(v));
  },
};

export const siteMenuTools: readonly Tool[] = [getSiteMenu, setSiteMenuTool, publishSiteMenuTool, unpublishSiteMenuTool];
