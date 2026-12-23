import { canManage } from "@/lib/auth/require";
import { ERASE_COPY } from "@/lib/compliance/people/copy";
import { waitingEraseAsks } from "@/lib/compliance/people/erase-asks";
import type { OutwardSource } from "../types";

/**
 * The erases a tool asked for, always waiting for a manager's press. The card names no one: the person's page says
 * who it is about to a person who can manage Growth.
 */
export const personEraseSource: OutwardSource = {
  kind: "person_erase",
  waiting: async (dbx, viewer) =>
    (await waitingEraseAsks(dbx)).map((ask) => ({
      kind: "person_erase" as const,
      id: ask.id,
      title: ERASE_COPY.askTitle,
      detail: ERASE_COPY.askWaits,
      href: "/settings/privacy#waiting",
      asks: ERASE_COPY.asks,
      askedBy: ask.askedBy ? { id: ask.askedBy, name: ask.askedByName ?? "Someone", agent: ask.askedByAgent } : null,
      askedAt: ask.askedAt,
      askedFor: null,
      // The note says how the request came in, so it likely names the person: for those who can manage Growth only.
      note: canManage(viewer) ? ask.note : null,
      where: ERASE_COPY.where,
      decide: viewer.kind !== "agent" && canManage(viewer),
    })),
};
