import { sql } from "drizzle-orm";
import { suiteLinks } from "@codefox/shared/apps/registry.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { HEAD } from "@/lib/brand/head";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { fennecPeer, practiceFennec } from "@/lib/config/env";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { enqueueChainOnBoot, enqueueJob, enqueueNextRun } from "@/lib/jobs/service";
import { deliverOutreachTimeline } from "@/lib/outbound/fennec-timeline";
import { readFennec } from "./mirror";
import { reportToFennec } from "./report";
import { isFresh, linkState, mirroredCounts } from "./state";
import { FENNEC_ACTIONS, LINK_COPY } from "./words";

export const MIRROR_EVERY_MS = 3 * 60 * 1000;
/**
 * While anyone is in an outreach sequence, so Fennec's unsubscribe, archive and do-not-call stop outreach within the
 * minute.
 */
export const OUTREACH_MIRROR_EVERY_MS = 60 * 1000;

async function outreachLive(dbx: DbOrTx): Promise<boolean> {
  const rows = (await dbx.execute(sql`SELECT 1 FROM enrolments WHERE state IN ('waiting', 'active', 'paused') LIMIT 1`)) as unknown as unknown[];
  return rows.length > 0;
}

export const REPORT_EVERY_MS = 60 * 1000;

export interface FennecLinkView {
  linked: boolean;
  /** It has no address to open. */
  practice: boolean;
  /** While linked. */
  fennecUrl: string | null;
  words: string;
  firstReadDone: boolean;
  /** When a read last went to the end; a send goes only within a minute of it. */
  lastRead: Date | null;
  fresh: boolean;
  /** At all. */
  lastAnswered: Date | null;
  lastFullRead: Date | null;
  contacts: number;
  archived: number;
  error: string | null;
  errorAt: Date | null;
}

export async function fennecLinkView(dbx: DbOrTx, now: Date = new Date()): Promise<FennecLinkView> {
  const peer = fennecPeer();
  if (!peer) {
    return { linked: false, practice: false, fennecUrl: null, words: LINK_COPY.alone, firstReadDone: false, lastRead: null, fresh: false, lastAnswered: null, lastFullRead: null, contacts: 0, archived: 0, error: null, errorAt: null };
  }
  const state = await linkState(dbx);
  const counts = await mirroredCounts(dbx);
  const practice = practiceFennec();
  return {
    linked: true,
    practice,
    fennecUrl: practice ? null : peer.origin,
    words: !state.firstReadAt ? LINK_COPY.firstRead : practice ? LINK_COPY.practice : LINK_COPY.linked,
    firstReadDone: state.firstReadAt !== null,
    lastRead: state.freshAt,
    fresh: isFresh(state, now),
    lastAnswered: state.answeredAt,
    lastFullRead: state.fullDoneAt,
    contacts: counts.mirrored,
    archived: counts.archived,
    error: state.error,
    errorAt: state.errorAt,
  };
}

/** An app running alone never names Fennec: null. */
export async function fennecSource(dbx: DbOrTx): Promise<{ state: "reading"; error: string | null } | { state: "empty" | "offer" } | null> {
  const link = await fennecLinkView(dbx);
  if (link.linked) return link.firstReadDone ? { state: "empty" } : { state: "reading", error: link.error };
  return suiteLinks("growth", process.env).some((app) => app.id === "fennec") ? { state: "offer" } : null;
}

export const READ_AGAIN_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} can read Fennec again now.`,
  alone: `${HEAD.name} is not linked to Fennec.`,
} as const;

export async function readFennecAgain(db: Db, by: User, batch = false): Promise<Refused | { queued: true } | { queued: false; alreadyAsked: true }> {
  if (!canManage(by)) return { error: READ_AGAIN_REFUSE.manage };
  if (!fennecPeer()) return { error: READ_AGAIN_REFUSE.alone };
  return db.transaction(async (tx) => {
    const job = await enqueueJob(tx, "fennec.mirror", { once: true }, { idempotencyKey: `fennec.mirror:now:${Math.floor(Date.now() / 60_000)}` });
    if (!job) return { queued: false, alreadyAsked: true } as const;
    if (!batch) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: FENNEC_ACTIONS.readAgain });
    return { queued: true } as const;
  });
}

export async function enqueueFennecOnBoot(dbx: DbOrTx = getDb()): Promise<void> {
  if (!fennecPeer()) return;
  await enqueueChainOnBoot(dbx, "fennec.mirror", "fennec.mirror:boot");
  await enqueueChainOnBoot(dbx, "fennec.report", "fennec.report:boot");
}

/** The chain's next turn first, then a read. */
export async function runFennecMirror(job: { id: string }, once: boolean): Promise<void> {
  const db = getDb();
  if (!once) await enqueueNextRun(db, "fennec.mirror", job.id, new Date(Date.now() + (await outreachLive(db) ? OUTREACH_MIRROR_EVERY_MS : MIRROR_EVERY_MS)));
  const read = await readFennec(db, { fullRead: true, maxPages: 40 });
  if (read.state === "more") await enqueueJob(db, "fennec.mirror", { once: true }, { idempotencyKey: `fennec.mirror:more:${job.id}` });
}

/** The chain's next turn first, then what is waiting. */
export async function runFennecReport(job: { id: string }, once: boolean): Promise<void> {
  const db = getDb();
  if (!once) await enqueueNextRun(db, "fennec.report", job.id, new Date(Date.now() + REPORT_EVERY_MS));
  const done = await reportToFennec(db);
  const outreach = await deliverOutreachTimeline(db);
  if (done.state === "more" || outreach.state === "more") await enqueueJob(db, "fennec.report", { once: true }, { idempotencyKey: `fennec.report:more:${job.id}` });
}
