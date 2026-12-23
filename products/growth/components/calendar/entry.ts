import type { GrowthState } from "@/components/moments/StateMark";
import type { Channel } from "@/components/moments/NetworkMarks";
import type { CalendarFace } from "@/lib/social/calendar-faces";
import { zoneDate } from "@/lib/time/zones";
import { waitingWords } from "@/lib/outward/words";

/**
 * `lib/social/calendar.ts`'s item (its instant as a string) with its face
 * (`lib/social/calendar-faces.ts`).
 */
export interface CalendarEntry {
  kind: string;
  id: string;
  title: string;
  at: string;
  state: string;
  words: string;
  tone: "success" | "warning" | "danger" | "info" | null;
  href: string;
  where: string;
  networks: string[];
  movable: boolean;
  fingerprint: string | null;
  face: CalendarFace | null;
  /** The series it belongs to, and its week in it ("Bay of the week", 3). */
  series: { id: string; name: string; week: number | null } | null;
}

export const entryKey = (e: Pick<CalendarEntry, "kind" | "id">) => `${e.kind}:${e.id}`;

/** Overdue while a line of it waits to be posted by hand past its time, else its state's. */
export const postMark = (p: Pick<CalendarEntry, "state"> & { handState?: string | null }): GrowthState => (p.handState === "overdue" ? "overdue" : stateOf(p));

export function stateOf(e: Pick<CalendarEntry, "state">): GrowthState {
  switch (e.state) {
    case "draft":
    case "scheduled":
    case "waiting":
    case "published":
    case "sending":
    case "paused":
    case "sent":
    case "failed":
      return e.state;
    case "todo":
      return "scheduled";
    case "done":
      return "published";
    case "skipped":
      return "cancelled";
    case "partly_published":
      return "partly";
    case "publishing":
      return "sending";
    case "cancelled":
      return "failed";
    default:
      return "draft";
  }
}

export const channelsOf = (e: Pick<CalendarEntry, "kind" | "networks">): Channel[] => (e.kind === "campaign" ? ["email"] : (e.networks as Channel[]));

/** It waits for this person, not for someone else. */
export const waitsForYou = (e: Pick<CalendarEntry, "state" | "words">) => e.state === "waiting" && e.words === waitingWords(true);

const two = (n: number) => String(n).padStart(2, "0");

export function wallOf(at: string, zone: string): { day: string; time: string; minute: number } {
  const z = zoneDate(new Date(at), zone);
  return { day: `${z.year}-${two(z.month)}-${two(z.day)}`, time: `${two(z.hour)}:${two(z.minute)}`, minute: z.hour * 60 + z.minute };
}

/** What waits for you first, then partly published, a post with a picture, an email. */
export function leadRank(e: CalendarEntry): number {
  if (waitsForYou(e)) return 0;
  if (e.state === "partly_published") return 1;
  if (e.kind === "post" && e.face?.picture) return 2;
  if (e.kind === "blog_post" && e.face?.picture) return 2;
  if (e.kind === "campaign") return 3;
  return 4;
}

/** The series line on a card: "Bay of the week: 3". */
export const seriesLine = (e: Pick<CalendarEntry, "series">) => (e.series ? (e.series.week ? `${e.series.name}: ${e.series.week}` : e.series.name) : undefined);

export const newPostHref = (day?: string, time?: string) => (day ? `/posts/new?date=${day}${time ? `&time=${encodeURIComponent(time)}` : ""}` : "/posts/new");

export interface CalendarSeries {
  id: string;
  name: string;
  weekday: number | null;
  dated: string[];
}

export const seriesPostHref = (day: string, series: string) => `${newPostHref(day)}&series=${encodeURIComponent(series)}`;

/** A post in a series whose name starts with the series' name drops it, since the series line says it. */
export function shownTitle(e: Pick<CalendarEntry, "title" | "series">): string {
  if (!e.series) return e.title;
  const name = e.series.name;
  if (e.title.toLowerCase().startsWith(name.toLowerCase())) {
    const rest = e.title.slice(name.length).replace(/^\s*[:,\-]\s*/, "").trim();
    if (rest) return rest[0]!.toUpperCase() + rest.slice(1);
  }
  return e.title;
}
