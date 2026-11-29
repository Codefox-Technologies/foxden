/**
 * The gardener's own options (B3), an admin's, stored in `brain_settings.options` for `garden` like
 * every part's (lib/brain/settings.ts). Each holds a good default, so nobody sets anything for it to work.
 *
 * - `cadence`, `weekday`, `hour`: when each space is tended, in the organisation's time zone (Settings,
 *   Notifications). Weekly on Monday at 07:00 until an admin says otherwise.
 * - `aiFixes`: whether a page behind the pages that link to it is checked against them by AI, with the fix it
 *   suggests written through the write path. Off, or with AI off, such a page is only listed in the note.
 * - `openMax`: the most of the gardener's suggestions waiting for a person in one space at once. Where AI only
 *   suggests, it suggests no more while that many wait; where AI writes, its certain fixes are versions and wait for
 *   nobody, while its suggestions (`suggest`) still count against it.
 * - `suggest` (H9): whether it suggests what lint cannot be sure of, for a person to accept or turn down: a link to the
 *   page nearest by meaning for a page with few links (from hybrid search's vectors, no model call), marking a file
 *   as a doc's PDF or Word copy, and merging two docs with one title. On for an organisation made after 0080 (a fresh
 *   install's), off for one already there until an admin switches it on (`suggestsByDefault`), so an upgrade never
 *   starts suggesting by itself.
 */
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";

export type GardenCadence = "daily" | "weekly";

export interface GardenOptions {
  cadence: GardenCadence;
  /** The day a weekly cadence runs: 1 Monday to 7 Sunday. */
  weekday: number;
  /** The hour it runs, 0 to 23, on the organisation's clock. */
  hour: number;
  aiFixes: boolean;
  openMax: number;
  suggest: boolean;
}

/** What a fresh install has: `suggest` reads off on an organisation made before 0080 (`gardenOptions`'s `fresh`). */
export const GARDEN_DEFAULTS: GardenOptions = { cadence: "weekly", weekday: 1, hour: 7, aiFixes: true, openMax: 10, suggest: true };
export const MAX_OPEN = 100;
export const GARDEN_KEYS = ["cadence", "weekday", "hour", "aiFixes", "openMax", "suggest"] as const;

const whole = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/**
 * Whether the organisation was made after 0080 ran (a fresh install's), so `suggest` is on until an admin says
 * otherwise; for one already there it is off until an admin switches it on. 0052's rule for hybrid search, by the same
 * comparison (`organisations.created_at` with the migration's `applied_at`).
 */
export async function suggestsByDefault(db: DbOrTx, organisationId: string): Promise<boolean> {
  const [row] = (await db.execute(sql`
    SELECT o.created_at >= coalesce((SELECT applied_at FROM schema_migrations WHERE name = '0080_brain_questions.sql'), '-infinity'::timestamptz) AS fresh
      FROM organisations o WHERE o.id = ${organisationId}`)) as unknown as Array<{ fresh: boolean }>;
  return row?.fresh ?? false;
}

/**
 * The options as stored, each with its default where it is missing or unreadable. `fresh` is `suggestsByDefault`: a
 * reader that leaves it out reads `suggest` as off where it was never set, the conservative answer.
 */
export function gardenOptions(raw: Record<string, unknown> | null | undefined, fresh = false): GardenOptions {
  return {
    cadence: raw?.cadence === "daily" || raw?.cadence === "weekly" ? raw.cadence : GARDEN_DEFAULTS.cadence,
    weekday: whole(raw?.weekday, 1, 7) ? raw!.weekday as number : GARDEN_DEFAULTS.weekday,
    hour: whole(raw?.hour, 0, 23) ? raw!.hour as number : GARDEN_DEFAULTS.hour,
    aiFixes: typeof raw?.aiFixes === "boolean" ? raw.aiFixes : GARDEN_DEFAULTS.aiFixes,
    openMax: whole(raw?.openMax, 1, MAX_OPEN) ? raw!.openMax as number : GARDEN_DEFAULTS.openMax,
    suggest: typeof raw?.suggest === "boolean" ? raw.suggest : fresh,
  };
}

/** A change's options, checked: the keys above and nothing else, each in range; or why not, in words. */
export function checkGardenOptions(raw: Record<string, unknown>): Record<string, unknown> | string {
  const extra = Object.keys(raw).filter((k) => !(GARDEN_KEYS as readonly string[]).includes(k));
  if (extra.length) return `The gardener takes ${GARDEN_KEYS.join(", ")}, not ${extra.join(", ")}.`;
  const out: Record<string, unknown> = {};
  if ("cadence" in raw) {
    if (raw.cadence !== "daily" && raw.cadence !== "weekly") return 'cadence is "daily" or "weekly".';
    out.cadence = raw.cadence;
  }
  if ("weekday" in raw) {
    if (!whole(raw.weekday, 1, 7)) return "weekday is a whole number, 1 (Monday) to 7 (Sunday).";
    out.weekday = raw.weekday;
  }
  if ("hour" in raw) {
    if (!whole(raw.hour, 0, 23)) return "hour is a whole number, 0 to 23, on the organisation's clock.";
    out.hour = raw.hour;
  }
  if ("aiFixes" in raw) {
    if (typeof raw.aiFixes !== "boolean") return "aiFixes is true or false.";
    out.aiFixes = raw.aiFixes;
  }
  if ("openMax" in raw) {
    if (!whole(raw.openMax, 1, MAX_OPEN)) return `openMax is a whole number of suggestions, 1 to ${MAX_OPEN}.`;
    out.openMax = raw.openMax;
  }
  if ("suggest" in raw) {
    if (typeof raw.suggest !== "boolean") return "suggest is true or false.";
    out.suggest = raw.suggest;
  }
  return out;
}
