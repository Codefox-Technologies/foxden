/**
 * What one person has on today, answered with that person's own access. Admin keeps no copy and the look changes
 * nothing.
 * The ask names their time zone: never use the server's. Something with a due date and no time is due that whole
 * day. What waits with no due date says since when, and stands after what is dated. What waits on nobody by name
 * is not on Today.
 */

import { z } from "zod";
import { zoneWallClock, zoneWallToUtc, isTimeZone } from "../time/zone.ts";
import { adminHome } from "../access/directory.ts";
import type { AppId } from "./events.ts";

/** The products that answer, in the menu's order. */
export const TODAY_PRODUCTS = [
  "fennec",
  "growth",
  "communications",
  "recall",
  "cape",
  "library",
  "corsac",
  "sechura",
] as const satisfies readonly AppId[];
export type TodayProduct = (typeof TODAY_PRODUCTS)[number];

/** The most items one answer carries; `more` says how many were left out. */
export const TODAY_MAX = 50;

const TITLE_MAX = 300;
const DAY_MS = 86_400_000;
const instant = z.string().datetime({ offset: true });

export const todayItemSchema = z
  .object({
    /** The product's own id for it. */
    id: z.string().min(1).max(200),
    /** What it is ("task", "meeting", "callback"...): a word for Admin, which knows some and draws any. */
    kind: z.string().regex(/^[a-z][a-z_]{0,39}$/),
    title: z.string().min(1).max(TITLE_MAX),
    /** Whom or what it is about. */
    detail: z.string().min(1).max(TITLE_MAX).nullable(),
    /** A meeting's start; null for something to do. */
    at: instant.nullable(),
    /** When something is due: a day, or a day and time; null for a meeting. */
    due: z.union([z.string().date(), instant]).nullable(),
    /**
     * Since when it waits on this person, for what has no due date: `at` and `due` are null then. An older Admin drops
     * such an item and counts it in `more`.
     */
    since: instant.optional(),
    overdue: z.boolean(),
    /** Its page: a path in the product, never an address. */
    href: z.string().max(1000).regex(/^\/(?![/\\])[^\s\\]*$/),
    /**
     * The one thing behind it, where another product may list the same (`callSubject`, `agreedSubject`): Admin shows
     * it once.
     */
    of: z.string().min(1).max(300).optional(),
    /** What the page may do to it here (`today.tick`): "done" is the only word so far. An older product says nothing. */
    can: z.array(z.string().max(40)).max(10).optional(),
  })
  .refine((item) => [item.at, item.due, item.since].filter(Boolean).length === 1, "an item is a meeting (at), something due (due) or something waiting (since)");
export type TodayItem = z.infer<typeof todayItemSchema>;

/** The names two products give the same thing. `key` is the hash of the item's words both of them key it by. */
export const callSubject = (callId: string) => `call:${callId}`;
export const agreedSubject = (meetingId: string, key: string) => `agreed:${meetingId}:${key}`;
/** A question asked in a room, by the reference its task carries (`library.room.question`). */
export const roomQuestionSubject = (ref: string) => `room-question:${ref}`;

/** One day of one time zone: its date, and the instants it starts and ends at. */
export interface TodayDay {
  zone: string;
  date: string;
  start: Date;
  end: Date;
}

/** The day `now` falls in, in `zone` (23 or 25 hours long where the clocks change). */
export function dayIn(zone: string, now: Date): TodayDay {
  const midnight = Math.floor(zoneWallClock(zone, now.getTime()) / DAY_MS) * DAY_MS;
  return {
    zone,
    date: new Date(midnight).toISOString().slice(0, 10),
    start: new Date(zoneWallToUtc(zone, midnight)),
    end: new Date(zoneWallToUtc(zone, midnight + DAY_MS)),
  };
}

/** Later than any date an item carries, and small enough that a millisecond still counts. */
const AFTER_DATED = 1e15;

/** What an item sorts by: a meeting's start, a due time, or the end of a due day; then what waits undated, the longest first. */
export function todayOrder(item: Pick<TodayItem, "at" | "due" | "since">, zone: string): number {
  if (item.since) return AFTER_DATED + Date.parse(item.since);
  const when = (item.at ?? item.due)!;
  return when.length === 10 ? zoneWallToUtc(zone, Date.parse(when) + DAY_MS) : Date.parse(when);
}

/** An item as a product gives it: whether it is overdue is worked out here, one way for all. */
export type TodayEntry = Omit<TodayItem, "overdue">;

export interface TodayAsk {
  /** The person, by this product's own user id. */
  user: string;
  day: TodayDay;
}

/** That person's items, with their own access: nothing they could not open. `left`: how many the read left out. */
export type ReadToday = (ask: TodayAsk) => Promise<{ items: TodayEntry[]; left?: number }>;

const clip = (text: string) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > TITLE_MAX ? `${one.slice(0, TITLE_MAX - 1)}…` : one;
};

/** The person, by this product's own user id, and the time zone their day is in. */
export const todayAskSchema = z.object({ user: z.string().min(1), zone: z.string().refine(isTimeZone, "not a time zone") });

/** One person's day here, as Admin takes it. */
export async function todayAnswer(ask: z.infer<typeof todayAskSchema>, read: ReadToday, now: number): Promise<{ items: TodayItem[]; more: number }> {
  const day = dayIn(ask.zone, new Date(now));
  const { items, left = 0 } = await read({ user: ask.user, day });
  const today = items.filter((item) =>
    item.since ? true : item.at ? Date.parse(item.at) >= day.start.getTime() && Date.parse(item.at) < day.end.getTime() : item.due !== null && (item.due.length === 10 ? item.due <= day.date : Date.parse(item.due) < day.end.getTime()),
  );
  const soonest = (a: TodayEntry, b: TodayEntry) => todayOrder(a, day.zone) - todayOrder(b, day.zone) || (a.id < b.id ? -1 : 1);
  // A long overdue list never pushes the day's meetings out of the answer.
  const kept = today.sort((a, b) => Number(b.at !== null) - Number(a.at !== null) || soonest(a, b)).slice(0, TODAY_MAX).sort(soonest);
  return {
    items: kept.map((item): TodayItem => ({
      ...item,
      title: clip(item.title) || "Untitled",
      detail: (item.detail && clip(item.detail)) || null,
      overdue: item.due !== null && todayOrder(item, day.zone) <= (item.due.length === 10 ? day.start.getTime() : now),
    })),
    more: left + today.length - kept.length,
  };
}

/** A product's answer as Admin reads it: null when it is not one; an item that does not parse is dropped and counted in `more`. */
export function readTodayAnswer(body: unknown): { items: TodayItem[]; more: number } | null {
  const answer = z.object({ items: z.array(z.unknown()).max(TODAY_MAX), more: z.number().int().nonnegative() }).safeParse(body);
  if (!answer.success) return null;
  const items = answer.data.items.flatMap((item) => {
    const parsed = todayItemSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
  return { items, more: answer.data.more + answer.data.items.length - items.length };
}

/**
 * A person ticks an item off, or takes that back. The product does what its own button does, as that person, with
 * their access checked again, and only to an item that is theirs. Asking for what is already so is no error.
 * What a meeting agreed can be in two products: the one ticked answers its `of`, and Admin asks the other to tick
 * what that person has under the same name.
 */
/** The products where an item can be ticked off. */
export const TODAY_DONE_PRODUCTS = [
  "fennec",
  "recall",
  "sechura",
] as const satisfies readonly TodayProduct[];

export const tickSchema = z.union([
  z.strictObject({ user: z.string().min(1), id: z.string().min(1).max(200), done: z.boolean() }),
  z.strictObject({ user: z.string().min(1), of: z.string().min(1).max(300), done: z.literal(true) }),
]);
/** The person by this product's own user id, and the item: one by its id, or whatever is theirs under a shared name. */
export type TodayTick = z.infer<typeof tickSchema>;

export const tickedSchema = z.object({ changed: z.array(z.string().min(1).max(200)).max(TODAY_MAX), of: z.string().min(1).max(300).optional() });
/** The ids this changed (none when it was already so), and the item's shared name. */
export type TodayTicked = z.infer<typeof tickedSchema>;

/** The meeting and item an `agreedSubject` names, or null for any other name. */
export function readAgreedSubject(of: string): { meetingId: string; key: string } | null {
  const [, meetingId, key] = /^agreed:(.+):([0-9a-f]{12}(?:_\d+)?)$/.exec(of) ?? [];
  return meetingId && key ? { meetingId, key } : null;
}

/** Tick it, or take it back. Null when there is no such item, or it is not this person's to tick. */
export type MarkToday = (tick: TodayTick) => Promise<TodayTicked | null>;

/** A product's answer to a tick as Admin reads it: "gone" when it refused, null when it did not answer or is older than ticking. */
export async function readTodayDoneAnswer(response: Response): Promise<TodayTicked | "gone" | null> {
  const body: unknown = await response.json().catch(() => null);
  if (response.status === 409) return z.object({ error: z.literal("gone") }).safeParse(body).success ? "gone" : null;
  const ticked = response.ok ? tickedSchema.safeParse(body) : null;
  return ticked?.success ? ticked.data : null;
}

/** What Admin answers the browser at `TODAY_LOOK_PATH`: every product's items as one day (`TodayPanel` in packages/brand). */
export interface TodayRow extends Pick<TodayItem, "title" | "detail" | "at" | "due" | "since" | "overdue" | "href"> {
  /** `<app>:<the product's id>`. */
  id: string;
  place: string;
  tick: boolean;
}

export interface TodayMarked {
  /** `<app>:<id>`: what Undo takes back. None when it was already so. */
  changed: string[];
  /** `gone`: not theirs to tick there any more. `silent`: the place did not answer. */
  refused: { place: string; why: "gone" | "silent" } | null;
  /** A place that holds the same thing and did not answer, so it may still be open there. */
  left: string | null;
}

export interface Today {
  meetings: TodayRow[];
  /**
   * Overdue first, then the rest of the day, each soonest first, then what waits with no due date, the longest
   * first.
   */
  due: TodayRow[];
  more: { place: string; count: number; href: string }[];
  silent: string[];
}

/** With the day it is about, so the browser words each time against the same one. */
export type TodayLook = Today & { day: { date: string; start: string } };

export const TODAY_LOOK_PATH = "/api/today";

/** Where the browser reads a person's day and ticks it off, with their Admin session. */
export interface TodaySource {
  url: string;
  /** Where somebody whose Admin session has ended signs in again. */
  signIn: string;
}

/**
 * For a product that draws the day on a page of its own: Admin's, on the terms of its bell (`inboxSource`). Null while
 * it is not connected. `without` leaves out the product's own items, which that page already lists.
 */
export function todaySourceFromEnv(env: Record<string, string | undefined>, without?: TodayProduct): TodaySource | null {
  const admin = adminHome(env)?.replace(/\/+$/, "");
  if (!admin || !env.CODEFOX_AUTH_FEED_SECRET?.trim()) return null;
  return { url: `${admin}${TODAY_LOOK_PATH}${without ? `?without=${without}` : ""}`, signIn: `${admin}/signin?next=/today` };
}
