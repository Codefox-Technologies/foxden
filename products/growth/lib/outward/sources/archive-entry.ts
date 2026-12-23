import { archiveAddressOf, waitingEntries } from "@/lib/emails/archive";
import type { OutwardSource } from "../types";

/**
 * A sent campaign a tool asked to show in its topic's public archive while the hold is on. Anyone who can use Growth
 * decides; an agent never does.
 */
export const archiveEntrySource: OutwardSource = {
  kind: "archive_entry",
  async waiting(dbx, viewer) {
    return (await waitingEntries(dbx)).map((r) => ({
      kind: "archive_entry" as const,
      id: r.campaign.id,
      title: r.campaign.name,
      detail: r.campaign.frozen?.subject ?? null,
      href: `/campaigns/${r.campaign.id}#archive`,
      asks: "Show it in the public archive",
      askedBy: r.entry.askedBy ? { id: r.entry.askedBy, name: r.askerName ?? "An agent", agent: r.askerKind === "agent" } : null,
      askedAt: r.entry.askedAt!,
      askedFor: null,
      note: r.entry.askNote,
      where: r.archiveSlug ? archiveAddressOf(r.archiveSlug) : "The topic's public archive",
      decide: viewer.kind !== "agent",
    }));
  },
};
