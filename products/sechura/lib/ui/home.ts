import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { changesWaitingOn, type WaitingChange } from "@/lib/changesets/proposals";
import { loadAccessScope } from "@/lib/access/boards";
import { countMyApprovals, listMyApprovals, type ApprovalListItem } from "@/lib/core/approvals/read";
import { myWork, type MyWork, type MyWorkGrouping } from "@/lib/core/mywork/my-work";
import { listSlaQueue, type SlaQueueItem } from "@/lib/core/sla/queue";
import type { Id } from "@/lib/core/types";
import { one, type Tx } from "@/lib/db/tx";
import { targetBreached } from "./home-view";
import { navBoards, type NavBoard } from "./nav-boards";

/**
 * Home runs no record query of its own, so it can't show or count a record the reads that decide access
 * would not.
 */

/** Past it, the panel says how many more there are. */
export const HOME_SIDE = 20;

export interface HomeSla {
  clockId: Id; recordId: Id; displayId: string; title: string; boardName: string | null;
  policy: string; dueAt: Date | null; breached: boolean; paused: boolean;
}
export type HomeBoard = NavBoard;
export interface HomeData {
  firstName: string;
  /** In the workspace's timezone. */
  hour: number;
  work: MyWork;
  /** `total`: all of them, past what is listed. */
  approvals: { waiting: ApprovalListItem[]; total: number; asked: ApprovalListItem[] };
  /** They need this person's yes. */
  changes: WaitingChange[];
  sla: { items: HomeSla[]; total: number; breached: number };
  boards: HomeBoard[];
}

const hourIn = (tz: string, now: Date) =>
  Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: tz }).format(now));

/**
 * A target has breached, is at risk by its policy's thresholds, or is past its deadline while the breach
 * is still being recorded.
 */
function atRisk(q: SlaQueueItem, now: Date): HomeSla | null {
  const breached = [q.response, q.resolution].some((t) => targetBreached(t, q.paused, now.getTime()));
  if (!breached && !q.atRisk) return null;
  return {
    clockId: q.clockId, recordId: q.record.id, displayId: q.record.displayId, title: q.record.title, boardName: null,
    policy: q.policy.name, dueAt: q.nextDueAt, breached, paused: q.paused,
  };
}

export async function loadHome(tx: Tx, actor: Actor, opts: { now?: Date; groupBy: MyWorkGrouping; includeDone: boolean }): Promise<HomeData> {
  const now = opts.now ?? new Date();
  const ws = await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${actor.principal.workspaceId}`);
  const work = await myWork(tx, actor, { now, groupBy: opts.groupBy, includeDone: opts.includeDone });
  const approvals = await listMyApprovals(tx, actor, { limit: 50, open: true });

  const scope = await loadAccessScope(tx, actor);
  const boardName = (id: Id) => (scope.grants.has(id) ? scope.boards.get(id)?.name ?? null : null);
  const sla = (await listSlaQueue(tx, actor, { limit: 200 }))
    .map((q) => { const r = atRisk(q, now); return r ? { ...r, boardName: boardName(q.record.boardId) } : null; })
    .filter((x): x is HomeSla => !!x)
    .sort((a, b) => Number(b.breached) - Number(a.breached) || (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity));

  return {
    firstName: actor.principal.name.split(/\s+/)[0] ?? actor.principal.name,
    hour: hourIn(ws?.timezone ?? "Europe/London", now),
    work,
    approvals: { waiting: approvals.filter((a) => a.role === "approver"), total: await countMyApprovals(tx, actor), asked: approvals.filter((a) => a.role === "requester") },
    changes: await changesWaitingOn(tx, actor),
    sla: { items: sla.slice(0, HOME_SIDE), total: sla.length, breached: sla.filter((x) => x.breached).length },
    boards: await navBoards(tx, scope),
  };
}
