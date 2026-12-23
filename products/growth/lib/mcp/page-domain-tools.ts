import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { addPageDomain, ADDED_SERVES, checkPageDomain, growthHost, listPageDomains, pageDomainsOn, removePageDomain, setFrontDoor, type ListedPageDomain, type PageDomainRow } from "@/lib/pages/domains";
import { DOMAIN_COPY } from "@/lib/pages/words";
import { ADD, answer, CHANGE, READ, refuse, type Tool } from "./kit";

/**
 * Adding and removing are a manager's; checking is anyone's. An address serves pages or short links; the blog chooses
 * its own on Blog settings.
 */

/** It changes the address's state, and reaches outside Growth. */
const CHECK = { ...CHANGE, openWorldHint: true } as const;
const DOMAIN_ID = { type: "string", description: "A domain_id from list_page_domains" } as const;

const domainOut = (d: PageDomainRow & Partial<Pick<ListedPageDomain, "pages" | "links" | "frontDoor">>) => ({
  domain_id: d.id,
  host: d.host,
  serves: d.serves,
  state: d.state,
  detail: d.checkDetail,
  checked_at: d.checkedAt?.toISOString() ?? null,
  served_over_https_at: d.lastServedAt?.toISOString() ?? null,
  ...(d.pages === undefined || d.serves === "links" ? {} : { pages: d.pages }),
  ...(d.serves === "links" && d.links !== undefined ? { links_shown: d.links, front_door: d.frontDoor ? { link_id: d.frontDoor.id, name: d.frontDoor.name, code: d.frontDoor.code, live: d.frontDoor.live } : null } : {}),
  record: { type: "CNAME", name: d.host, value: growthHost() },
});

const listPageDomainsTool: Tool = {
  def: {
    name: "list_page_domains",
    title: "List page domains",
    description:
      "List the subdomains of the company's own that pages or short links live at (go.yourcompany.com, l.yourcompany.com). As " +
      "Settings, Websites shows them: each domain_id, host, serves (pages, blog, links), state (pending: not pointing " +
      "here yet, ready, failing: no longer pointing here), the check's sentence, the pages on it, or for an address for " +
      "short links the links shown on it and its front_door, and the DNS record to make. own_addresses_possible is false when this server's front " +
      "door cannot fetch certificates for them, and then none can be added. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const on = pageDomainsOn();
    return answer({ own_addresses_possible: on, ...(on ? {} : { why: DOMAIN_COPY.off }), domains: (await listPageDomains(getDb())).map(domainOut) });
  },
};

const addPageDomainTool: Tool = {
  def: {
    name: "add_page_domain",
    title: "Add a page domain",
    description:
      "Add a subdomain of the company's own (go.yourcompany.com, never yourcompany.com) for pages to live at, or for short " +
      "links to answer at its root (serves: links, such as l.yourcompany.com/open-day), and check its DNS at once. As " +
      "Settings, Websites' Add does, for a manager. Returns it with the DNS record to make; pages use one for pages " +
      "(a page file's domain), short links any (create_short_link with domain_id).",
    inputSchema: {
      type: "object",
      properties: {
        host: { type: "string", maxLength: 253, description: "The address alone, such as go.yourcompany.com" },
        serves: { type: "string", enum: [...ADDED_SERVES], description: "What it is for: pages (the default), or links, where a short link's code answers at its root and nothing else is served" },
      },
      required: ["host"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await addPageDomain(getDb(), ctx.user, args.host, undefined, args.serves);
    if (isRefused(done)) return refuse(done.error);
    return answer(domainOut(done));
  },
};

const updatePageDomainTool: Tool = {
  def: {
    name: "update_page_domain",
    title: "Choose an address's front door",
    description:
      "Choose the front door of an address for short links: the live short link (front_door_link_id, from list_short_links) " +
      "that anyone opening the address alone goes to, or null for none (they are told nothing is there). As its Front door " +
      "on Settings, Websites does, for a manager. Never held: it can only name a link already live. Returns the address.",
    inputSchema: {
      type: "object",
      properties: { domain_id: DOMAIN_ID, front_door_link_id: { type: ["string", "null"], description: "A live link_id from list_short_links, or null for none" } },
      required: ["domain_id", "front_door_link_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const done = await setFrontDoor(db, ctx.user, strArg(args.domain_id), args.front_door_link_id);
    if (isRefused(done)) return refuse(done.error);
    return answer(domainOut((await listPageDomains(db)).find((d) => d.id === done.id) ?? done));
  },
};

const checkPageDomainTool: Tool = {
  def: {
    name: "check_page_domain",
    title: "Check a page domain again",
    description:
      "Check now whether a page domain's DNS points at this server, and keep the answer. As Check now on Settings, " +
      "Websites does; anyone can. Returns it as list_page_domains gives it.",
    inputSchema: { type: "object", properties: { domain_id: DOMAIN_ID }, required: ["domain_id"] },
    annotations: CHECK,
  },
  handler: async (ctx, args) => {
    const done = await checkPageDomain(getDb(), ctx.user, strArg(args.domain_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(domainOut(done));
  },
};

const removePageDomainTool: Tool = {
  def: {
    name: "remove_page_domain",
    title: "Remove a page domain",
    description:
      "Take a page domain off, so no page can live there. As its Remove on Settings, Websites does, for a manager. " +
      "Refused while a page that is not archived is on it, or a live or waiting short link is shown on it (the refusal " +
      "names them): move or archive the pages, turn the links off or move them, first. Returns { domain_id, host, removed: true }.",
    inputSchema: { type: "object", properties: { domain_id: DOMAIN_ID }, required: ["domain_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await removePageDomain(getDb(), ctx.user, strArg(args.domain_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ domain_id: done.id, host: done.host, removed: true });
  },
};

export const pageDomainTools: readonly Tool[] = [listPageDomainsTool, addPageDomainTool, updatePageDomainTool, checkPageDomainTool, removePageDomainTool];
