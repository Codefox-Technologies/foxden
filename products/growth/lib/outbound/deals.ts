import { and, arrayOverlaps, eq, inArray, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { contacts, enrolments, fennecDeals, fennecStageNames } from "@/lib/db/schema";
import { stopFor } from "./engine/stop";
import { getOutreachSettings } from "./settings";

/**
 * Only a move stops anyone: a deal read again where it was changes nothing. Fennec's event comes in seconds;
 * revenue's read every ten minutes is the fallback. Each runs in the transaction that learnt it.
 */

export async function dealStageStops(dbx: DbOrTx, stageId: string | null, status: "open" | "won" | "lost" = "open", named?: readonly string[]): Promise<boolean> {
  if (status !== "open") return true;
  if (!stageId) return false;
  const dealStages = named ?? (await getOutreachSettings(dbx)).dealStages;
  if (dealStages.includes(stageId)) return true;
  const [stage] = await dbx
    .select({ won: fennecStageNames.won, lost: fennecStageNames.lost })
    .from(fennecStageNames)
    .where(and(eq(fennecStageNames.kind, "deal_stage"), eq(fennecStageNames.id, stageId)));
  return Boolean(stage?.won || stage?.lost);
}

export async function stopForDealPeople(tx: DbOrTx, contactFennecIds: readonly string[], at: Date): Promise<number> {
  if (contactFennecIds.length === 0) return 0;
  const people = await tx
    .selectDistinct({ id: contacts.id })
    .from(contacts)
    .innerJoin(enrolments, eq(enrolments.contactId, contacts.id))
    .where(and(inArray(contacts.fennecContactId, [...contactFennecIds]), inArray(enrolments.state, ["waiting", "active", "paused"])));
  let stopped = 0;
  for (const p of people) stopped += (await stopFor(tx, { contactId: p.id }, "in_deal", { userId: null, via: "system" }, { at })).stopped.length;
  return stopped;
}

export async function dealMoved(tx: DbOrTx, dealId: string, toStageId: string, at: Date): Promise<number> {
  const [deal] = await tx.select({ contactFennecIds: fennecDeals.contactFennecIds }).from(fennecDeals).where(eq(fennecDeals.id, dealId));
  if (!deal || !(await dealStageStops(tx, toStageId))) return 0;
  return stopForDealPeople(tx, deal.contactFennecIds, at);
}

/** Since when, or null. */
export interface InDeal {
  customerSince: Date | null;
  openSince: Date | null;
}

/** What it means for an add is admission's (`./admit.ts`). */
export async function inDeals(dbx: DbOrTx, people: ReadonlyArray<{ contactId: string; fennecContactId: string | null }>): Promise<Map<string, InDeal>> {
  const out = new Map<string, InDeal>();
  const known = people.filter((p) => p.fennecContactId !== null);
  if (known.length === 0) return out;
  const deals = await dbx
    .select({ people: fennecDeals.contactFennecIds, status: fennecDeals.status, openedAt: fennecDeals.openedAt, wonAt: fennecDeals.wonAt })
    .from(fennecDeals)
    .where(and(arrayOverlaps(fennecDeals.contactFennecIds, known.map((p) => p.fennecContactId!)), inArray(fennecDeals.status, ["open", "won"]), isNull(fennecDeals.goneAt)));
  if (deals.length === 0) return out;
  const first = (at: Date[]): Date | null => (at.length ? new Date(Math.min(...at.map((d) => d.getTime()))) : null);
  for (const p of known) {
    const theirs = deals.filter((d) => d.people.includes(p.fennecContactId!));
    const customerSince = first(theirs.filter((d) => d.status === "won").map((d) => d.wonAt ?? d.openedAt));
    const openSince = first(theirs.filter((d) => d.status === "open").map((d) => d.openedAt));
    if (!customerSince && !openSince) continue;
    out.set(p.contactId, { customerSince, openSince });
  }
  return out;
}

export interface DealSeen {
  id: string;
  status: "open" | "won" | "lost";
  stageId: string | null;
  contactFennecIds: readonly string[];
}

/** In the page's transaction, with each deal as it was before the page. */
export async function dealsRead(tx: DbOrTx, rows: readonly DealSeen[], before: ReadonlyMap<string, { status: string; stageId: string | null }>, at: Date): Promise<number> {
  const moved = rows.filter((r) => {
    const was = before.get(r.id);
    if (was) return was.status !== r.status || was.stageId !== r.stageId;
    // A deal first seen already won or lost is history, not a conversation that just began.
    return r.status === "open";
  });
  if (moved.length === 0) return 0;
  const { dealStages } = await getOutreachSettings(tx);
  let stopped = 0;
  for (const r of moved) {
    if (await dealStageStops(tx, r.stageId, r.status, dealStages)) stopped += await stopForDealPeople(tx, r.contactFennecIds, at);
  }
  return stopped;
}
