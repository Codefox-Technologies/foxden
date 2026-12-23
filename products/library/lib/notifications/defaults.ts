/**
 * An organisation's time zone, how often everyone is told what waits for them, and after how many days an
 * item has waited long. Until an admin sets them, the operator's `LIBRARY_DEFAULT_TIME_ZONE` and these
 * defaults stand.
 */
import { eq } from "drizzle-orm";
import { isTimeZone } from "@codefox/shared/time/zone.ts";
import { togetherSettings } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { audit, noticeDefaults } from "@/lib/db/schema";
import { lookAgain } from "@/lib/waiting/schedule";
import { newId } from "@/lib/ids";
import type { Viewer } from "@/lib/spaces/access";
import type { WaitingEvery } from "@/lib/db/schema";
import { MAX_OVERDUE_DAYS } from "./words";

export { MAX_OVERDUE_DAYS };

export const WAITING_EVERY = ["daily", "weekly", "off"] as const satisfies readonly WaitingEvery[];
/** Until an admin chooses: a summary of what waits once a week, and an item marked once it has waited a week. */
const WAITING_DEFAULTS = { every: "weekly" as WaitingEvery, overdueDays: 7 };

interface OrganisationDefaults {
  timeZone: string;
  /** How often everyone is told what waits for them (0082). */
  waitingEvery: WaitingEvery;
  /** Days after which a waiting item is marked as waiting long (0082). */
  waitingOverdueDays: number;
  set: { timeZone: boolean; waitingEvery: boolean; waitingOverdueDays: boolean };
}

export async function organisationDefaults(db: DbOrTx, organisationId: string): Promise<OrganisationDefaults> {
  const [row] = await db.select().from(noticeDefaults).where(eq(noticeDefaults.organisationId, organisationId));
  return {
    timeZone: row?.timeZone && isTimeZone(row.timeZone) ? row.timeZone : togetherSettings().defaultTimeZone,
    waitingEvery: row?.waitingEvery ?? WAITING_DEFAULTS.every,
    waitingOverdueDays: row?.waitingOverdueDays ?? WAITING_DEFAULTS.overdueDays,
    set: { timeZone: !!row?.timeZone, waitingEvery: row?.waitingEvery != null, waitingOverdueDays: row?.waitingOverdueDays != null },
  };
}

export interface DefaultsChange {
  timeZone?: string;
  waitingEvery?: WaitingEvery;
  waitingOverdueDays?: number;
}

export async function setOrganisationDefaults(db: DbOrTx, admin: Viewer, change: DefaultsChange): Promise<void> {
  if (admin.role !== "admin") throw new Error("Only a manager can change everyone's defaults.");
  if (change.timeZone !== undefined && !isTimeZone(change.timeZone)) throw new Error("Choose a time zone from the list.");
  if (change.waitingEvery !== undefined && !(WAITING_EVERY as readonly string[]).includes(change.waitingEvery)) throw new Error("Choose daily, weekly or off.");
  if (change.waitingOverdueDays !== undefined && !(Number.isInteger(change.waitingOverdueDays) && change.waitingOverdueDays >= 1 && change.waitingOverdueDays <= MAX_OVERDUE_DAYS)) {
    throw new Error(`Choose a number of days from 1 to ${MAX_OVERDUE_DAYS}.`);
  }
  const set = {
    ...(change.timeZone !== undefined ? { timeZone: change.timeZone } : {}),
    ...(change.waitingEvery !== undefined ? { waitingEvery: change.waitingEvery } : {}),
    ...(change.waitingOverdueDays !== undefined ? { waitingOverdueDays: change.waitingOverdueDays } : {}),
  };
  await db.transaction(async (tx) => {
    if (Object.keys(set).length) {
      const row = { ...set, updatedBy: admin.id, updatedAt: new Date() };
      await tx.insert(noticeDefaults).values({ organisationId: admin.organisationId, ...row }).onConflictDoUpdate({ target: noticeDefaults.organisationId, set: row });
      // When each summary of what waits is due follows the zone and how often: everyone is looked at again.
      if (change.timeZone !== undefined || change.waitingEvery !== undefined) await lookAgain(tx, { organisationId: admin.organisationId });
    }
    await tx.insert(audit).values({ id: newId("aud"), organisationId: admin.organisationId, actorId: admin.id, action: "notices.defaults", subjectKind: "organisation", subjectId: admin.organisationId, detail: { ...change } });
  });
}
