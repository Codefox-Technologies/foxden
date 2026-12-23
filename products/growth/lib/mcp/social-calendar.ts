import { TIME_HOW } from "@/lib/social/words";
import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import type { CalendarItem, CalendarKind } from "@/lib/outward/types";
import { CALENDAR_COPY, CALENDAR_KINDS, calendarBetween, moveCalendarItem, periodOf, STATE_GROUP_IDS, STATE_GROUPS, type StateGroup } from "@/lib/social/calendar";
import { answer, CHANGE, READ, refuse, type Tool } from "./kit";

const KINDS = CALENDAR_KINDS.map((k) => k.kind);
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const SOON_MS = 3_600_000;
const instant = (raw: unknown): Date | null => (typeof raw === "string" && INSTANT.test(raw.trim()) ? new Date(raw.trim()) : null);
const list = (raw: unknown): string[] => (Array.isArray(raw) ? raw.map(String) : typeof raw === "string" && raw ? raw.split(",") : []);

export const calendarItemOut = (i: CalendarItem) => ({
  kind: i.kind,
  id: i.id,
  title: i.title,
  at: iso(i.at),
  state: i.state,
  words: i.words,
  where: i.where,
  networks: i.networks ?? [],
  href: i.href,
  movable: i.movable,
  ...(i.fingerprint ? { fingerprint: i.fingerprint } : {}),
});

const listCalendar: Tool = {
  def: {
    name: "list_calendar",
    title: "List what is on the calendar",
    description:
      "What is on the calendar between two days (this week, next week, a month): email campaigns, social posts, blog posts and each outreach sequence's steps due that day, " +
      "each on its day. Oldest first, each with its kind, id, title, time, its state in words, where it is sent and " +
      "whether you may move it. At most 62 days and 500 items a call. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "The period's start, an ISO 8601 instant with its offset" },
        to: { type: "string", description: "The period's end (not included), an ISO 8601 instant with its offset" },
        kinds: { type: "array", items: { type: "string", enum: [...KINDS] }, description: `Only these kinds: ${KINDS.join(", ")}` },
        networks: { type: "array", items: { type: "string" }, description: "Only posts to these networks: bluesky, mastodon, linkedin, facebook, instagram" },
        states: { type: "array", items: { type: "string", enum: [...STATE_GROUP_IDS] }, description: "Only these states: draft, waiting, scheduled, out (sent or published), failed (did not go), queue (posts in the queue), todo, done, skipped" },
        plan_id: { type: "string", description: "Optional: only the things in this plan (pln_..., from list_plans)" },
      },
      required: ["from", "to"],
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const from = instant(args.from);
    const to = instant(args.to);
    const period = from && to ? periodOf(from, to) : { error: 'Give from and to as instants with their offset, such as "2026-12-07T00:00:00Z".' };
    if (isRefused(period)) return refuse(period.error);
    const kinds = list(args.kinds);
    const states = list(args.states);
    const bad = kinds.find((k) => !(KINDS as string[]).includes(k)) ?? states.find((s) => !(s in STATE_GROUPS));
    if (bad) return refuse(`${bad} is not a kind (${KINDS.join(", ")}) or a state (${STATE_GROUP_IDS.join(", ")}).`);
    const { items, cut } = await calendarBetween(getDb(), period.from, period.to, ctx.user, { kinds: kinds as CalendarKind[], networks: list(args.networks), states: states as StateGroup[], plan: typeof args.plan_id === "string" && args.plan_id.trim() ? args.plan_id.trim() : undefined });
    const { queuedIds } = await import("@/lib/social/queue");
    const postIds = items.filter((i) => i.kind === "post").map((i) => i.id);
    const queued = await queuedIds(getDb(), postIds);
    const { repeatsOf } = await import("@/lib/social/repeats");
    const repeats = await repeatsOf(getDb(), postIds);
    return answer({ items: items.map((i) => ({ ...calendarItemOut(i), ...(i.kind === "post" ? { in_queue: queued.has(i.id), repeat: repeats.get(i.id) ?? null } : {}) })), ...(cut ? { cut: CALENDAR_COPY.cut } : {}) });
  },
};

const moveItem: Tool = {
  def: {
    name: "move_calendar_item",
    title: "Move something on the calendar to another time",
    description:
      "Move one dated item to another time, by its own rule: a scheduled campaign is scheduled again (as " +
      "schedule_campaign; while the hold is on a tool may not change a person's schedule), a post by its own rules, a " +
      "scheduled blog post as move_blog_post (while the hold is on, an ask). " +
      "Only what list_calendar says is movable moves; a time that has passed is refused. Returns the item as it now stands.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: [...KINDS], description: `What it is: ${KINDS.join(", ")}` },
        id: { type: "string", description: "Its id, from list_calendar" },
        at: { type: "string", description: "The new time, an ISO 8601 instant with its offset" },
        fingerprint: { type: "string", description: "Optional: the fingerprint list_calendar gave; refused if it changed since" },
        confirm: { type: "string", description: "To move it to within the hour from now: pass confirm equal to id, as schedule_post asks" },
      },
      required: ["kind", "id", "at"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await moveOne(ctx.user, { kind: args.kind, id: args.id, at: args.at, fingerprint: args.fingerprint, confirm: args.confirm });
    if (!done.ok) return refuse(done.error);
    return answer({ item: calendarItemOut(done.item), ...(done.said ? { said: done.said } : {}) });
  },
};

async function moveOne(user: User, raw: { kind: unknown; id: unknown; at: unknown; fingerprint?: unknown; confirm?: unknown }, db: DbOrTx = getDb()): Promise<{ ok: true; item: CalendarItem; said: string | null } | { ok: false; error: string }> {
  const at = instant(raw.at);
  if (!at) return { ok: false, error: TIME_HOW };
  // Within the hour it is all but a send: the same confirm schedule_post asks.
  if (at.getTime() - Date.now() < SOON_MS && strArg(raw.confirm) !== strArg(raw.id)) return { ok: false, error: `That is within the hour: pass confirm equal to id (${strArg(raw.id)}) to move it so soon.` };
  const fingerprint = strArg(raw.fingerprint) || undefined;
  const done = await moveCalendarItem(db as Db, user, strArg(raw.kind), strArg(raw.id), { at, fingerprint }, "tool");
  if (isRefused(done)) return { ok: false, error: done.error };
  return { ok: true, item: done.item, said: done.said };
}

const MOVE_ITEMS_MAX = 50;
/** Rolls back a dry run's transaction, keeping its answer. */
class DryRun extends Error {}

const moveItems: Tool = {
  def: {
    name: "move_calendar_items",
    title: "Move several things on the calendar to other times",
    description:
      `Move up to ${MOVE_ITEMS_MAX} dated items at once, each by the rule move_calendar_item applies (a scheduled campaign is scheduled again, ` +
      "a post by its own rules, a scheduled blog post as move_blog_post; while the hold is on a tool may not change a person's " +
      "schedule, and a blog post's move asks), one after the other, each on its own: one that is refused does not stop the " +
      "rest. Returns one result per item, in order, { index, kind, id, ok, item, said } or { index, kind, id, ok: false, error }. " +
      "With dry_run, each rule runs and is rolled back: it says what would be refused or moved, and nothing moves or is asked. " +
      "A time within the hour needs the item's confirm equal to its id, as move_calendar_item asks. Changes calendar times.",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          minItems: 1,
          maxItems: MOVE_ITEMS_MAX,
          description: `1 to ${MOVE_ITEMS_MAX} things to move, each { kind, id, at } and optionally fingerprint (from list_calendar, refused if the item changed since) and confirm`,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["kind", "id", "at"],
            properties: {
              kind: { type: "string", enum: [...KINDS], description: `What it is: ${KINDS.join(", ")}` },
              id: { type: "string", description: "Its id, from list_calendar" },
              at: { type: "string", description: "The new time, an ISO 8601 instant with its offset" },
              fingerprint: { type: "string", description: "Optional: the fingerprint list_calendar gave; refused if it changed since" },
              confirm: { type: "string", description: "To move it to within the hour from now: equal to id" },
            },
          },
        },
        dry_run: { type: "boolean", description: "Optional: true runs every item's rule and rolls it back, so nothing moves and nothing is asked; the answer says what each would do" },
      },
      required: ["items"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const items = args.items;
    if (!Array.isArray(items) || items.length < 1 || items.length > MOVE_ITEMS_MAX) return refuse(`Give items as a list of 1 to ${MOVE_ITEMS_MAX} things to move.`);
    if (args.dry_run !== undefined && typeof args.dry_run !== "boolean") return refuse("dry_run is true or false.");
    const dry = args.dry_run === true;
    const results: Array<Record<string, unknown>> = [];
    for (const [index, raw] of items.entries()) {
      const it = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
      const head = { index, kind: typeof it.kind === "string" ? it.kind : null, id: typeof it.id === "string" ? it.id : null };
      if (!head.kind || !head.id || typeof it.at !== "string") {
        results.push({ ...head, ok: false, error: "Each item is { kind, id, at }." });
        continue;
      }
      if (!(KINDS as string[]).includes(head.kind)) {
        results.push({ ...head, ok: false, error: `${head.kind} is not a kind of calendar item: ${KINDS.join(", ")}.` });
        continue;
      }
      try {
        let done: Awaited<ReturnType<typeof moveOne>>;
        if (dry) {
          // The item's own rule runs inside a transaction that is rolled back whatever it says: nothing is kept, held or asked.
          done = { ok: false, error: "" };
          try {
            await getDb().transaction(async (tx) => {
              done = await moveOne(ctx.user, it as never, tx as unknown as DbOrTx);
              throw new DryRun();
            });
          } catch (err) {
            if (!(err instanceof DryRun)) throw err;
          }
        } else done = await moveOne(ctx.user, it as never);
        results.push(done.ok ? { ...head, ok: true, ...(dry ? { would_move: true } : {}), item: calendarItemOut(done.item), ...(done.said ? { said: done.said } : {}) } : { ...head, ok: false, error: done.error });
      } catch (err) {
        // One item that fails unexpectedly is that item's result; the others still ran.
        results.push({ ...head, ok: false, error: `This item could not be moved just now (${err instanceof Error ? err.message.slice(0, 160) : "an error"}). Nothing was changed for it.` });
      }
    }
    const okCount = results.filter((r) => r.ok).length;
    return answer({ dry_run: dry, ...(dry ? { would_move: okCount } : { moved: okCount }), refused: results.length - okCount, results });
  },
};

export const calendarTools: readonly Tool[] = [listCalendar, moveItem, moveItems];
