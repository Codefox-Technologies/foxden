import { mustAsk, type Via } from "@/lib/outward/hold";
import { eq } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import { TRACKING_REFUSE } from "./words";

/**
 * The workspace's "Track opens and clicks" switch, and how long they are kept (`keepMonths` null: until deleted). A
 * send reads the switch once, when it starts: a campaign already sent keeps what it was sent with.
 */

export const KEEP_MONTHS = { min: 1, max: 120 } as const;

export interface Tracking {
  on: boolean;
  /** Null: until deleted (the default). */
  keepMonths: number | null;
  /** Clicks are counted either way. */
  countOpens: boolean;
}

export async function getTracking(dbx: DbOrTx): Promise<Tracking> {
  const [row] = await dbx
    .select({ on: instanceSettings.trackOpensClicks, keepMonths: instanceSettings.emailEventsKeepMonths, countOpens: instanceSettings.countOpens })
    .from(instanceSettings)
    .where(eq(instanceSettings.id, "default"))
    .limit(1);
  return row ?? { on: true, keepMonths: null, countOpens: true };
}

function onOf(raw: unknown): boolean | null {
  if (typeof raw === "boolean") return raw;
  if (raw === "on" || raw === "true") return true;
  if (raw === "off" || raw === "false" || raw === "") return false;
  return null;
}

export async function setTracking(db: Db, by: User, input: TrackingInput, via: Via = "screen"): Promise<Refused | Tracking & { changed: boolean }> {
  return db.transaction((tx) => setTrackingIn(tx, by, input, via));
}

export interface TrackingInput {
  on?: unknown;
  keepMonths?: unknown;
  countOpens?: unknown;
}

/** In the caller's transaction: Compliance's presets apply it beside other switches, all or nothing. */
export async function setTrackingIn(tx: Tx, by: User, input: TrackingInput, via: Via): Promise<Refused | Tracking & { changed: boolean }> {
  if (!canManage(by)) return { error: TRACKING_REFUSE.manage };
  const set: Partial<typeof instanceSettings.$inferInsert> = {};
  if (input.on !== undefined) {
    const on = onOf(input.on);
    if (on === null) return { error: "Say on or off." };
    set.trackOpensClicks = on;
  }
  if (input.countOpens !== undefined) {
    const on = onOf(input.countOpens);
    if (on === null) return { error: "Say on or off." };
    set.countOpens = on;
  }
  if (input.keepMonths === null) set.emailEventsKeepMonths = null;
  else if (input.keepMonths !== undefined && input.keepMonths !== "") {
    const months = typeof input.keepMonths === "number" ? input.keepMonths : Number(String(input.keepMonths).trim());
    if (!Number.isInteger(months) || months < KEEP_MONTHS.min || months > KEEP_MONTHS.max) return { error: TRACKING_REFUSE.keep };
    set.emailEventsKeepMonths = months;
  }
  const was = await getTracking(tx);
  // Keeping until deleted keeps more: while the hold is on, a tool's move to it is a person's.
  if (set.emailEventsKeepMonths === null && was.keepMonths !== null && (await mustAsk(tx, by, via))) return { error: TRACKING_REFUSE.untilDeletedByTool };
  // Turning tracking on collects more: a person's while the hold is on; off is free.
  if (set.trackOpensClicks === true && !was.on && (await mustAsk(tx, by, via))) return { error: TRACKING_REFUSE.onByTool };
  // A longer period keeps more too; a shorter one is free.
  if (typeof set.emailEventsKeepMonths === "number" && was.keepMonths !== null && set.emailEventsKeepMonths > was.keepMonths && (await mustAsk(tx, by, via))) return { error: TRACKING_REFUSE.longerByTool };
  // Counting opens collects more: a person's while the hold is on; off is free.
  if (set.countOpens === true && !was.countOpens && (await mustAsk(tx, by, via))) return { error: TRACKING_REFUSE.opensOnByTool };
  // By the names the tool gives them: Compliance reads a switch's last change by its name.
  const fields = [
    set.trackOpensClicks !== undefined && set.trackOpensClicks !== was.on ? "on" : null,
    set.emailEventsKeepMonths !== undefined && set.emailEventsKeepMonths !== was.keepMonths ? "keep_months" : null,
    set.countOpens !== undefined && set.countOpens !== was.countOpens ? "count_opens" : null,
  ].filter((f) => f !== null);
  if (fields.length === 0) return { ...was, changed: false };
  await tx.update(instanceSettings).set({ ...set, updatedAt: new Date() }).where(eq(instanceSettings.id, "default"));
  const now = await getTracking(tx);
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "tracking.changed", targetType: "settings", meta: { on: now.on, keep_months: now.keepMonths, count_opens: now.countOpens, fields: fields.join(",") } });
  return { ...now, changed: true };
}
