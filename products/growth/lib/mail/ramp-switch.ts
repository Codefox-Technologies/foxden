import { and, eq, isNull } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { mailDailyCounts, sendingDomainDays, sendingDomains } from "@/lib/db/schema";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { dailyAllowance, utcDay } from "./allowance";
import { domainCapFor } from "./ramp";
import { RAMP_REFUSE } from "./words";

/**
 * A domain's slow start, on or off, for a person who can manage Growth. Off loosens a limit, so while the hold is on
 * a tool may not turn it off; on tightens, so it is open either way, and starts again from the first week. Today's
 * row follows at once. The lock order is the take's: the workspace's day row, the domain's day row, then the domain.
 */
export async function setDomainRamp(db: Db, by: User, domainId: string, on: boolean, via: Via = "screen", now: Date = new Date()): Promise<Refused | { domainId: string; rampOn: boolean; changed: boolean }> {
  if (!canManage(by)) return { error: RAMP_REFUSE.manage };
  const day = utcDay(now);
  return db.transaction(async (tx) => {
    await tx.insert(mailDailyCounts).values({ day, sent: 0 }).onConflictDoNothing();
    await tx.select({ day: mailDailyCounts.day }).from(mailDailyCounts).where(eq(mailDailyCounts.day, day)).for("update");
    const [d] = await tx.select({ rampOff: sendingDomains.rampOff }).from(sendingDomains).where(and(eq(sendingDomains.id, domainId), isNull(sendingDomains.removedAt))).limit(1);
    if (!d) return { error: RAMP_REFUSE.notFound };
    if (!on && (await mustAsk(tx, by, via))) return { error: RAMP_REFUSE.offByTool };
    if (d.rampOff === !on) return { domainId, rampOn: on, changed: false };
    const { limit } = await dailyAllowance(tx, now);
    await tx
      .update(sendingDomainDays)
      .set({ cap: on ? domainCapFor({ rampOff: false, startedOn: null }, day, [], limit) : null })
      .where(and(eq(sendingDomainDays.domainId, domainId), eq(sendingDomainDays.day, day)));
    await tx
      .update(sendingDomains)
      .set(on ? { rampOff: false, rampStartedOn: null, updatedAt: now } : { rampOff: true, updatedAt: now })
      .where(eq(sendingDomains.id, domainId));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "mail.domain_ramp_changed", targetType: "sending_domain", targetId: domainId, meta: { on, via } });
    return { domainId, rampOn: on, changed: true };
  });
}
