/**
 * When the gardener tends each space (B3). A periodic task in the delivery lane
 * (lib/outbox/handlers/brain.ts) asks, for every organisation where the gardener is on, which period is due on the
 * organisation's clock (its time zone, Settings, Notifications) and enqueues one job per space for it:
 *
 * - **A period** is a day, or a week starting on the admin's weekday, and it is due from its hour. The period tended is
 *   always the latest one whose hour has come, so a fresh install (or a gardener switched on mid-week) tends at once,
 *   and then on its schedule.
 * - **One run per space and period:** the run's slot is the space and the period (lib/brain/runs.ts), so a retried
 *   job, a second worker or a restart tends a space once. A run that failed is tried again the next hour.
 * - **Which spaces:** every space the brain's identity can open (its own personal space among them, and one it was made
 *   a member of), where the gardener is not switched off; never a mirrored space (its pages are kept in git).
 * - **An upgraded install does nothing** until an admin switches the gardener on (lib/brain/settings.ts `whyOff`,
 *   `brain_on_by_default`); nothing here makes an identity for an organisation where it is off.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { brainRuns, organisations } from "@/lib/db/schema";
import { addDays, localTime, zonedInstant } from "@/lib/notifications/digest";
import { organisationDefaults } from "@/lib/notifications/defaults";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { listSpaces } from "@/lib/spaces/access";
import { brainIdentity, type IdentityDeps } from "../identity";
import { orgSwitch, whyOff } from "../settings";
import { gardenOptions, type GardenOptions } from "./options";

export const GARDEN_JOB = "library.deliver.brain.garden" as const;

/** 1 Monday to 7 Sunday, for a calendar date (no zone is involved). */
export function isoWeekday(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
  return day === 0 ? 7 : day;
}

/**
 * The latest period whose hour has come at `now`: its first day (YYYY-MM-DD, on the zone's clock), which names it,
 * and the instant it was due. Pure.
 */
export function gardenPeriod(now: Date, o: Pick<GardenOptions, "cadence" | "weekday" | "hour">, zone: string): { period: string; due: Date } {
  let date = localTime(now, zone).date;
  if (o.cadence === "weekly") date = addDays(date, -((isoWeekday(date) - o.weekday + 7) % 7));
  let due = zonedInstant(date, o.hour, zone);
  if (now < due) {
    date = addDays(date, o.cadence === "weekly" ? -7 : -1);
    due = zonedInstant(date, o.hour, zone);
  }
  return { period: date, due };
}

/** The slot a space's run for a period is kept under. */
export const gardenSlot = (spaceId: string, period: string) => `${spaceId}:${period}`;

export interface ScheduleDeps extends IdentityDeps {
  env?: Env;
  /** Only these organisations (a test's own); every organisation otherwise. */
  organisationIds?: string[];
}

/** Enqueues a tending job for every space whose period is due and not yet tended. Answers how many it enqueued. */
export async function scheduleGardens(db: Db, now = new Date(), deps: ScheduleDeps = {}): Promise<number> {
  const orgs = deps.organisationIds
    ? deps.organisationIds
    : (await db.select({ id: organisations.id }).from(organisations)).map((o) => o.id);
  let queued = 0;
  for (const organisationId of orgs) {
    if (await whyOff(db, organisationId, "garden", null, deps.env)) continue;
    const options = gardenOptions((await orgSwitch(db, organisationId, "garden")).options);
    const { period } = gardenPeriod(now, options, (await organisationDefaults(db, organisationId)).timeZone);
    const identity = await brainIdentity(db, organisationId, { env: deps.env, decide: deps.decide });
    if (!identity.ok) continue;
    const candidates = [];
    for (const space of await listSpaces(db, identity.viewer)) {
      if (space.kind === "mirrored") continue;
      if (await whyOff(db, organisationId, "garden", space.id, deps.env)) continue;
      candidates.push(space.id);
    }
    if (!candidates.length) continue;
    // A slot a run finished, stopped or is running now is left; only a failed one is tried again.
    const taken = new Set(
      (
        await db
          .select({ slot: brainRuns.slot })
          .from(brainRuns)
          .where(and(eq(brainRuns.organisationId, organisationId), eq(brainRuns.capability, "garden"), inArray(brainRuns.slot, candidates.map((s) => gardenSlot(s, period))), sql`${brainRuns.status} <> 'failed'`))
      ).map((r) => r.slot),
    );
    const hour = now.toISOString().slice(0, 13);
    for (const spaceId of candidates) {
      const slot = gardenSlot(spaceId, period);
      if (taken.has(slot)) continue;
      // The hour is in the key, so a failed run is tried again once an hour, and a second sweep that hour adds nothing.
      const id = await enqueueDelivery(db, GARDEN_JOB, { organisationId, spaceId, period }, { idempotencyKey: `${GARDEN_JOB}:${organisationId}:${slot}:${hour}` });
      if (id) queued++;
    }
  }
  return queued;
}
