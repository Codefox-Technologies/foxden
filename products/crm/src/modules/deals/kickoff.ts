import { sql as dsql } from "drizzle-orm";
import { firstResponseDueAt } from "@/common/business-days";
import { newId } from "@/common/ids";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { tasks } from "@/db/schema";
import { activeUserIdByEmail } from "@/modules/auth/members";
import { closingPaperName } from "@/modules/paper/kinds";
import { getSettings } from "@/modules/settings/registry";
import { kickoffTitle } from "./kickoff-title";
import { getDeal } from "./service";

/**
 * Play 18, W-6: the delivery kickoff, raised when an opportunity is won.
 *
 * It lands on the configured delivery owner — a setting, not a name in a rule,
 * so it survives somebody's holiday and fits an instance that is not ours — or,
 * with nobody configured or nobody active by that address, in the shared queue,
 * where it is visible rather than lost. One per deal, ever: the database's
 * partial unique index says so, which is the one guard that both a re-win and a
 * worker running the same job twice meet. A deal that leaves won cancels it
 * (`moveDealStage`); a re-win opens the same row again with the new dates.
 */

/**
 * The `create_kickoff_task` rule action. Null when there is nothing to raise —
 * the deal is not won (it was reopened before the job ran) — or when it was
 * raised before.
 */
export async function createKickoffTask(tx: DbOrTx, dealId: string, now = new Date()): Promise<string | null> {
  const deal = await getDeal(tx, dealId);
  if (!deal || deal.status !== "won") return null;
  const origin = env().APP_ORIGIN.replace(/\/$/, "");
  const pulse = env().PULSE_HANDOFF_URL?.replace(/\/$/, "");
  const body = [
    `Opportunity: ${origin}/deals/${deal.id}`,
    deal.pulseDiscoveryChannelId && pulse ? `Pulse channel: ${pulse}/console/discovery/${deal.pulseDiscoveryChannelId}` : null,
  ]
    .filter(Boolean)
    .join("\n");
  const title = kickoffTitle(deal, await closingPaperName(tx, deal.id));
  const ownerId = await activeUserIdByEmail(tx, (await getSettings(tx)).deliveryOwner);
  const dueAt = firstResponseDueAt(now);
  const [row] = await tx
    .insert(tasks)
    .values({
      id: newId("tsk"),
      title,
      body,
      subjectType: "deal",
      subjectId: deal.id,
      dealId: deal.id,
      contactId: deal.contactId,
      ownerId,
      dueAt,
      slaKind: "kickoff",
    })
    // The deal's one kickoff row already exists. It is picked up again only
    // when it was closed before THIS win — the deal was reopened (which cancels
    // it) and won again — so delivery hears of the new win and its new date.
    // The same job run twice after delivery finished it changes nothing.
    .onConflictDoUpdate({
      target: tasks.dealId,
      targetWhere: dsql`${tasks.slaKind} = 'kickoff'`,
      set: { title, body, ownerId, dueAt, completedAt: null },
      setWhere: dsql`${tasks.completedAt} IS NOT NULL AND ${tasks.completedAt} < ${deal.wonAt?.toISOString() ?? null}::timestamptz`,
    })
    .returning({ id: tasks.id });
  return row?.id ?? null;
}
