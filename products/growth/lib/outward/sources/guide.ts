import { PART_WORDS, waitingGuideChanges, type PublicGuidePart } from "@/lib/guides/held-changes";
import { waitingNewGuides } from "@/lib/guides/switched-off";
import { GUIDE_ASK_COPY } from "@/lib/guides/words";
import type { OutwardSource } from "../types";

/**
 * A tool's guide made switched off, a tool's ask to turn one on, and a tool's change to what a live guide's visitors
 * read or get, its file included, while the hold is on. Anyone who can use Growth decides; an agent never does.
 */
const WHERE = "Every page, post and site that offers it";

export const guideSource: OutwardSource = {
  kind: "guide",
  async waiting(dbx, viewer) {
    const decide = viewer.kind !== "agent";
    const made = (await waitingNewGuides(dbx)).map(({ guide, askedByName, askedByAgent }) => ({
      kind: "guide" as const,
      id: guide.id,
      title: guide.name,
      detail: guide.title,
      href: `/guides/${guide.id}`,
      asks: GUIDE_ASK_COPY.asks,
      askedBy: guide.askedBy ? { id: guide.askedBy, name: askedByName ?? "An agent", agent: askedByAgent } : null,
      askedAt: guide.askedAt!,
      askedFor: null,
      note: guide.askNote,
      where: WHERE,
      decide,
    }));
    const changes = (await waitingGuideChanges(dbx)).map(({ change, guide, askedByName, askedByAgent }) => ({
      kind: "guide" as const,
      id: guide.id,
      title: guide.name,
      detail: change.fields.map((f) => PART_WORDS[f as PublicGuidePart] ?? f).join(", "),
      href: `/guides/${guide.id}`,
      asks: change.fields.includes("fileId") && change.fields.length === 1 ? "Change the file people get" : "Change what visitors read",
      askedBy: change.askedBy ? { id: change.askedBy, name: askedByName ?? "An agent", agent: askedByAgent } : null,
      askedAt: change.askedAt,
      askedFor: null,
      note: change.askNote,
      where: WHERE,
      decide,
    }));
    return [...made, ...changes];
  },
};
