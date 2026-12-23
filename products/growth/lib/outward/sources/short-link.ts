import { env } from "@/lib/config/env";
import { listShortLinks } from "@/lib/pages/links";
import type { OutwardSource } from "../types";

/**
 * The short links a tool asked to turn on while the hold is on. A person decides on the link's own page; an agent
 * never does.
 */
export const shortLinkSource: OutwardSource = {
  kind: "short_link",
  async waiting(dbx, viewer) {
    const views = await listShortLinks(dbx, { state: "waiting" });
    const host = new URL(env().BASE_URL).host;
    return views.map((v) => ({
      kind: "short_link" as const,
      id: v.link.id,
      title: v.link.name,
      detail: v.page ? `To the page ${v.page.name}` : `To ${new URL(v.link.destination!).host}`,
      href: `/links/${v.link.id}`,
      asks: "Turn it on",
      askedBy: v.link.askedBy ? { id: v.link.askedBy, name: v.askedByName ?? "An agent", agent: v.askedByAgent } : null,
      askedAt: v.link.askedAt!,
      askedFor: null,
      note: v.link.askNote,
      where: `${host}/go/${v.link.code}`,
      decide: viewer.kind !== "agent",
    }));
  },
};
