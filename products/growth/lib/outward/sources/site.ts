import { canManage } from "@/lib/auth/require";
import { PART_WORDS, waitingSiteChanges, type PublicSitePart } from "@/lib/sites/held-changes";
import { waitingNewSites } from "@/lib/sites/switched-off";
import { SITE_ASK_COPY } from "@/lib/sites/words";
import type { OutwardSource } from "../types";

/**
 * The company's websites that wait, while the hold is on: a site a tool added or asked to turn on, a tool's change to
 * a live one, and its pop-up. Turning a site on, and a change to where it answers, is a manager's to decide; what it
 * shows and its pop-up, anyone's who can use the app; never an agent's.
 */
const WHERE_PARTS = ["origins", "privacyUrl"];

function asksOf(fields: readonly string[]): string {
  if (fields.some((f) => WHERE_PARTS.includes(f))) return "Change where the website answers";
  if (fields.includes("popupOn")) return "Turn on the website's pop-up";
  if (fields.includes("popup")) return "Change the website's pop-up";
  return "Change what the website shows";
}

export const siteSource: OutwardSource = {
  kind: "site",
  async waiting(dbx, viewer) {
    const person = viewer.kind !== "agent";
    const made = (await waitingNewSites(dbx)).map(({ site, askedByName, askedByAgent }) => ({
      kind: "site" as const,
      id: site.id,
      title: site.name,
      detail: site.origins.join(", "),
      href: `/sites/${site.id}`,
      asks: SITE_ASK_COPY.asks,
      askedBy: site.askedBy ? { id: site.askedBy, name: askedByName ?? "An agent", agent: askedByAgent } : null,
      askedAt: site.askedAt!,
      askedFor: null,
      note: site.askNote,
      where: site.origins.join(", "),
      decide: person && canManage(viewer),
    }));
    const changes = (await waitingSiteChanges(dbx)).map(({ change, site, askedByName, askedByAgent }) => ({
      kind: "site" as const,
      id: site.id,
      title: site.name,
      detail: change.fields.map((f) => PART_WORDS[f as PublicSitePart] ?? f).join(", "),
      href: `/sites/${site.id}`,
      asks: asksOf(change.fields),
      askedBy: change.askedBy ? { id: change.askedBy, name: askedByName ?? "An agent", agent: askedByAgent } : null,
      askedAt: change.askedAt,
      askedFor: null,
      note: change.askNote,
      where: site.origins.join(", "),
      decide: person && (canManage(viewer) || !change.fields.some((f) => WHERE_PARTS.includes(f))),
    }));
    return [...made, ...changes];
  },
};
