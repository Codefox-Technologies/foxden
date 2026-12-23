import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { getDestination, listDestinations, removeDestination, testDestination, turnOffDestination, turnOnDestination, type DestinationView } from "@/lib/destinations/destinations";
import { DESTINATION_REFUSE } from "@/lib/destinations/words";
import { HEAD } from "@/lib/brand/head";
import { destinationEventsView, eventCounts } from "@/lib/outgoing-events/view";
import { answer, CHANGE, confirmProp, DESTROY, READ, refuse, type Tool } from "./kit";

/**
 * Anyone reads them, sends a test and turns one off; a manager turns one on and removes one. No tool adds one or
 * makes a webhook's secret, and no answer carries an address or a secret: the address posts into the company's own
 * channel, so it is handed over on Settings alone.
 */

const DESTINATION_ID = { type: "string", description: "A destination_id from list_destinations" } as const;
const REACHES = { ...CHANGE, openWorldHint: true } as const;
const SEND_TEST = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;

/** Never its address or its secret, only how a person knows it. */
const out = (d: DestinationView) => ({
  destination_id: d.id,
  kind: d.kind,
  name: d.name,
  address_hint: d.addressHint,
  state: d.state,
  last_posted_at: d.lastPostedAt?.toISOString() ?? null,
  last_error: d.lastError,
  failing_since: d.failingSince?.toISOString() ?? null,
  used_by: d.usedBy.map((u) => ({ label: u.label, href: u.href })),
});

const listDestinationsTool: Tool = {
  def: {
    name: "list_destinations",
    title: "List Slack, Teams and webhook destinations",
    description:
      `List the places ${HEAD.name} posts to outside itself, as Settings, Connections shows them: each destination_id, its kind ` +
      "(slack, teams, webhook), its name, how a person knows its address (its host and last four characters; never the address), its " +
      "state (on, off, failing: the receiver refused and nothing goes until a person tries again), when it last posted, its last " +
      "error, what posts there, and how many event types post there (event_count). A manager adds one on that page only. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const all = await listDestinations(getDb());
    const counts = await eventCounts(getDb(), all.map((d) => d.id));
    return answer({ destinations: all.map((d) => ({ ...out(d), event_count: counts.get(d.id) ?? 0 })) });
  },
};

const getDestinationTool: Tool = {
  def: {
    name: "get_destination",
    title: "Get a destination and its posts",
    description:
      "One destination as list_destinations gives it, with its last 50 posts: each post_id, what posted it (test, alert, journey), " +
      "what it carried, its state (queued, sending, posted, failed, dropped), its tries, the receiver's status and the reason in plain " +
      "words. Never what a post said. And its events: each type it takes (events), what each post says about a person " +
      "(person_block: id, or id_and_email), its day's limit, today's count, and what waits or was dropped while it failed. " +
      "Changes nothing.",
    inputSchema: { type: "object", properties: { destination_id: DESTINATION_ID }, required: ["destination_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const d = await getDestination(getDb(), strArg(args.destination_id));
    if (!d) return refuse(DESTINATION_REFUSE.notFound);
    const ev = (await destinationEventsView(getDb(), d.id))!;
    return answer({
      ...out(d),
      events: ev.events.map((e) => ({ type: e.type, said: e.label, chosen_at: e.chosenAt.toISOString() })),
      person_block: ev.carriesEmail ? "id_and_email" : "id",
      event_daily_cap: ev.cap,
      events_today: ev.today,
      events_skipped_today: ev.skippedToday,
      events_waiting: ev.waiting,
      events_dropped_since_on: ev.droppedSinceOn,
      posts: d.posts.map((p) => ({
        post_id: p.id,
        source: p.source,
        summary: p.summary,
        state: p.state,
        attempts: p.attempts,
        status: p.status,
        reason: p.reason,
        at: p.createdAt.toISOString(),
        finished_at: p.finishedAt?.toISOString() ?? null,
      })),
    });
  },
};

const testDestinationTool: Tool = {
  def: {
    name: "test_destination",
    title: "Send a destination a test post",
    description:
      "Send the fixed test post to a destination now, as Send a test on Settings does; anyone can, at most once a minute each. It " +
      `says only that it is a test from ${HEAD.name}. Never changes the destination's state (turn_on_destination tries a failing one ` +
      "again). With event_type, a sample of that event instead, as Send a sample does: marked test, with a made-up person, " +
      "shaped exactly as a real one for this destination; only for an event it takes. Returns { arrived, status, said }.",
    inputSchema: {
      type: "object",
      properties: { destination_id: DESTINATION_ID, event_type: { type: "string", description: "An event type the destination takes (get_destination's events), for a sample of it" } },
      required: ["destination_id"],
    },
    annotations: SEND_TEST,
  },
  handler: async (ctx, args) => {
    const done = await testDestination(getDb(), ctx.user, strArg(args.destination_id), { eventType: args.event_type });
    if (isRefused(done)) return refuse(done.error);
    return answer({ arrived: done.arrived, status: done.status, said: done.said });
  },
};

const turnOffDestinationTool: Tool = {
  def: {
    name: "turn_off_destination",
    title: "Turn a destination off",
    description:
      "Stop posting to a destination at once, as Turn off on Settings does; anyone can, and it is never held. Posts waiting for it " +
      "are dropped, and nothing more is queued for it until a manager turns it on. Returns { destination_id, changed, state }.",
    inputSchema: { type: "object", properties: { destination_id: DESTINATION_ID }, required: ["destination_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const id = strArg(args.destination_id);
    const done = await turnOffDestination(getDb(), ctx.user, id);
    if (isRefused(done)) return refuse(done.error);
    return answer({ destination_id: id, changed: done.changed, state: "off" });
  },
};

const turnOnDestinationTool: Tool = {
  def: {
    name: "turn_on_destination",
    title: "Turn a destination on",
    description:
      "Turn a destination back on, as Turn on on Settings does, for a person who can manage (never an agent). A failing one is " +
      "tried again: a test post goes first, and it is on only if the test arrives; then its waiting posts go. While the hold is on, " +
      "one an alert rule or a journey posts through, or with posts waiting, is a person's to turn on, on Settings. Returns " +
      "{ destination_id, changed, state, tested }.",
    inputSchema: { type: "object", properties: { destination_id: DESTINATION_ID }, required: ["destination_id"] },
    annotations: REACHES,
  },
  handler: async (ctx, args) => {
    const id = strArg(args.destination_id);
    const done = await turnOnDestination(getDb(), ctx.user, id, { via: "tool" });
    if (isRefused(done)) return refuse(done.error);
    return answer({ destination_id: id, changed: done.changed, state: "on", tested: done.tested });
  },
};

const removeDestinationTool: Tool = {
  def: {
    name: "remove_destination",
    title: "Remove a destination",
    description:
      "Remove a destination for good, as Remove on Settings does, for a person who can manage (never an agent): its address is " +
      "deleted, its posts with it, and whatever posted there stops. Refused while something must keep it (the refusal says what). " +
      "Returns { destination_id, removed: true }.",
    inputSchema: { type: "object", properties: { destination_id: DESTINATION_ID, ...confirmProp("destination_id") }, required: ["destination_id", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "destination_id" },
  },
  handler: async (ctx, args) => {
    const id = strArg(args.destination_id);
    const done = await removeDestination(getDb(), ctx.user, id);
    if (isRefused(done)) return refuse(done.error);
    return answer({ destination_id: id, removed: true });
  },
};

export const destinationTools: readonly Tool[] = [listDestinationsTool, getDestinationTool, testDestinationTool, turnOffDestinationTool, turnOnDestinationTool, removeDestinationTool];
