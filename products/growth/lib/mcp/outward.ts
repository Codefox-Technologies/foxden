import { getDb } from "@/lib/db/client";
import { holdOn } from "@/lib/outward/hold";
import { waitingForPeople } from "@/lib/outward/registry";
import type { OutwardKind } from "@/lib/outward/types";
import { answer, READ, refuse, type Tool } from "./kit";

const KINDS: readonly OutwardKind[] = [
  "campaign",
  "journey",
  "page",
  "short_link",
  "post",
  "form",
  "blog_post",
  "guide",
  "site",
  "reply",
  "ad_audience",
  "ad_conversion",
  "site_tracking",
  "archive_entry",
  "results_share",
  "results_report",
  "score_rules",
  "sequence",
  "outreach_reply",
  "person_erase",
];

const listWaitingTool: Tool = {
  def: {
    name: "list_waiting",
    title: "List everything waiting for a person",
    description:
      "List everything a tool asked to send or publish that waits for a person while the hold is on, as \"Waiting for " +
      "you\" on Home shows it (kind by kind, campaigns first, oldest ask first within each), or of one kind: each kind, " +
      "id, title, what it asks, who asked and when (or, where nobody asked, held_by: the rule that holds it), " +
      "the time it asks for, the note, where it would go (read now) and whether you may decide. A person releases each, " +
      "or sends it back with a reason, on its own page; no tool does either. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: { kind: { type: "string", enum: [...KINDS], description: `Only this kind (${KINDS.join(", ")})` } },
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const kind = args.kind === undefined ? undefined : KINDS.find((k) => k === args.kind);
    if (args.kind !== undefined && !kind) return refuse(`kind is one of ${KINDS.join(", ")}.`);
    const db = getDb();
    const items = await waitingForPeople(db, ctx.user, kind);
    return answer({
      waiting: items.map((i) => ({
        kind: i.kind,
        id: i.id,
        title: i.title,
        asks: i.asks,
        asked_by: i.askedBy ? { name: i.askedBy.name, agent: i.askedBy.agent } : null,
        // Nobody asked: the rule that holds it, else null.
        held_by: i.heldBy ?? null,
        asked_at: i.askedAt.toISOString(),
        asked_for: i.askedFor ? i.askedFor.toISOString() : null,
        note: i.note,
        where: i.where,
        you_decide: i.decide,
        ...(i.count !== undefined ? { count: i.count } : {}),
        // id is "<post>:<account>", and only its person marks it, on its page.
        ...(i.byHand ? { by_hand: true } : {}),
        // id is "<post>:<link>", released on the post's page.
        ...(i.onPage ? { review_link: true } : {}),
      })),
      hold_on: await holdOn(db),
    });
  },
};

export const outwardTools: readonly Tool[] = [listWaitingTool];
