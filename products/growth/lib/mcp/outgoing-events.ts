import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { CATALOGUE, EVENT_TYPES, EXAMPLE_CONTACT, wordsOf, type EventType } from "@/lib/outgoing-events/catalogue";
import { stopDestinationEvents, STOP_MAX } from "@/lib/outgoing-events/choose";
import { eventBody } from "@/lib/outgoing-events/emit";
import { GROUP_WORDS } from "@/lib/outgoing-events/words";
import { answer, CHANGE, READ, refuse, type Tool } from "./kit";

/**
 * An assistant may stop an event going somewhere; it never chooses one or turns email addresses on, which widen what
 * leaves the company: a manager does that, on the destination's page.
 */

const DESTINATION_ID = { type: "string", description: "A destination_id from list_destinations" } as const;

/** With a made-up person and ids. */
function exampleBody(type: EventType): Record<string, unknown> {
  const entry = CATALOGUE[type];
  const { body } = eventBody(type, { subject: entry.example.subject as never, data: entry.example.data as never, contact: { id: EXAMPLE_CONTACT.id, email: EXAMPLE_CONTACT.email, fennecId: null } }, true);
  return { id: "dpo_8Hc2mQ4kZp7tR1vX", type, product: "growth", at: "2026-12-07T11:40:12.418Z", ...body };
}

const listGrowthEventsTool: Tool = {
  def: {
    name: "list_growth_events",
    title: `List the events ${HEAD.name} sends to webhooks`,
    description:
      `What can ${HEAD.name} send to Zapier, n8n, Make, a webhook, Slack or Teams when someone signs up, subscribes, unsubscribes, ` +
      "clicks, a campaign goes out or a post is published: every event type, with its group, what it means, its version, which " +
      "destinations take it, whether it names a person, the keys of what it is about and of its facts, and an example body. " +
      `Events: list_growth_events says what ${HEAD.name} posts to webhooks and channels; a person who can manage chooses them on ` +
      "Settings, on a destination's page; stop_destination_events stops one. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () =>
    answer({
      events: EVENT_TYPES.map((type) => {
        const e = CATALOGUE[type];
        return {
          type,
          group: GROUP_WORDS[e.group],
          said: wordsOf(type).label,
          about: wordsOf(type).about,
          v: e.v,
          kinds: e.kinds === "all" ? ["webhook", "slack", "teams"] : ["webhook"],
          names_a_person: e.person === "yes" ? "yes" : e.person === "id" ? "id_only" : "no",
          subject_keys: Object.keys(e.subject),
          data_keys: Object.keys(e.data),
          example: exampleBody(type),
        };
      }),
    }),
};

const stopDestinationEventsTool: Tool = {
  def: {
    name: "stop_destination_events",
    title: "Stop events posting to a destination",
    description:
      "Stop one or more events posting to a Slack or Teams channel or a webhook, as Stop on the destination's page does: anyone " +
      `who can use ${HEAD.name} may, and it is never held. Name the destination and the event types (1 to ${STOP_MAX}, from ` +
      "get_destination's events). Returns { stopped, not_chosen, events } (events: what it still takes). Choosing an event again " +
      "is a person's, on the page.",
    inputSchema: {
      type: "object",
      properties: { destination_id: DESTINATION_ID, event_types: { type: "array", items: { type: "string" }, minItems: 1, maxItems: STOP_MAX, description: "Event types to stop, such as growth.form.signed_up" } },
      required: ["destination_id", "event_types"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await stopDestinationEvents(getDb(), ctx.user, strArg(args.destination_id), args.event_types);
    if (isRefused(done)) return refuse(done.error);
    return answer({ stopped: done.stopped, not_chosen: done.notChosen, events: done.events });
  },
};

export const outgoingEventTools: readonly Tool[] = [listGrowthEventsTool, stopDestinationEventsTool];
