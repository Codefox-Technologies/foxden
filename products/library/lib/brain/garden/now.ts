/**
 * "Tend this space now" (H9): an admin asks the gardener to tend one space at once, outside its
 * schedule, from the space's Checks view or over MCP (`tend_space`). It never runs by itself.
 *
 * - **A run like any other.** One job in the delivery lane (`library.deliver.brain.garden`) for a period of its own
 *   (`asked-<minute>`), so the run has its own slot in the run log, is capped like every run, takes nothing from the
 *   week's run (which still comes on schedule) and sends its own note.
 * - **One at a time, and not in a loop.** Asked while a job for the space waits (one whose period no run has finished
 *   or stopped: `gardenSlot`), the answer is that one; while the
 *   gardener is tending the space, it is refused; and within `TEND_NOW_FLOOR_MS` of the space's last run (asked or
 *   scheduled), it is refused with the time it may be asked again. The checks and the enqueue hold one lock per space,
 *   so two admins asking at once make one job.
 * - **Everything a run needs, said first.** The gardener on for the organisation and the space, the brain's agent
 *   able to act and to open the space, and the space not mirrored; otherwise the words say what is missing.
 * - **Audited** (`brain.tend`, with who asked).
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { env, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { audit, brainRuns, jobOutbox } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { getSpace, type Viewer } from "@/lib/spaces/access";
import { brainIdentity, type IdentityDeps } from "../identity";
import { RUN_LEASE_MS } from "../runs";
import { OFF_WORDS, whyOff, type OffReason } from "../settings";
import { GARDEN_JOB } from "./schedule";

/** The least time between two runs in one space, when an admin asks for one. */
export const TEND_NOW_FLOOR_MS = 60 * 60_000;

export type TendNowRefusal = "forbidden" | "not-found" | "mirrored" | OffReason | "identity" | "unreadable" | "running" | "too-soon";

export type TendNow = { status: "queued"; period: string; already: boolean } | { status: "refused"; why: TendNowRefusal; words: string; retryAt?: Date };

export const TEND_NOW_WORDS = {
  forbidden: "Only a manager asks the gardener to tend a space now.",
  "not-found": "There is no space by that id that you can open.",
  mirrored: "A mirrored space is kept in git, so the gardener never tends it.",
  unreadable: "The brain's agent cannot open this space. A manager of the space can add it as a member.",
  running: "The gardener is tending this space now. Its run shows on Settings, Brain when it ends.",
} as const;

const refused = (why: TendNowRefusal, words: string, retryAt?: Date): TendNow => ({ status: "refused", why, words, ...(retryAt ? { retryAt } : {}) });

export interface TendNowDeps extends IdentityDeps {
  env?: Env;
  now?: Date;
}

/** Asks the gardener to tend one space now, for an admin. Answers the job's period, or why not. */
export async function tendNow(db: DbOrTx, admin: Viewer, spaceId: string, deps: TendNowDeps = {}): Promise<TendNow> {
  if (admin.role !== "admin" || admin.kind === "agent") return refused("forbidden", TEND_NOW_WORDS.forbidden);
  const e = deps.env ?? env();
  const now = deps.now ?? new Date();
  const org = admin.organisationId;
  const space = await getSpace(db, admin, { id: spaceId });
  if (!space) return refused("not-found", TEND_NOW_WORDS["not-found"]);
  if (space.kind === "mirrored") return refused("mirrored", TEND_NOW_WORDS.mirrored);
  const off = await whyOff(db, org, "garden", space.id, e);
  if (off) return refused(off, OFF_WORDS[off]);
  const identity = await brainIdentity(db, org, { env: e, decide: deps.decide });
  if (!identity.ok) return refused("identity", identity.words);
  if (!(await getSpace(db, identity.viewer, { id: space.id }))) return refused("unreadable", TEND_NOW_WORDS.unreadable);

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`library.garden.now:${space.id}`}, 0))`);
    // A job waits only while its slot has no run that finished or stopped: an old failed job whose period was tended
    // since will do nothing, and is not an answer.
    const [waiting] = await tx
      .select({ payload: jobOutbox.payload })
      .from(jobOutbox)
      .where(
        and(
          eq(jobOutbox.kind, GARDEN_JOB),
          inArray(jobOutbox.status, ["pending", "running", "failed"]),
          sql`${jobOutbox.payload}->>'spaceId' = ${space.id}`,
          sql`${jobOutbox.payload}->>'organisationId' = ${org}`,
          sql`NOT EXISTS (SELECT 1 FROM brain_runs r WHERE r.organisation_id = ${org} AND r.capability = 'garden' AND r.status IN ('done', 'stopped')
                AND r.slot = ${space.id}::text || ':' || (${jobOutbox.payload}->>'period'))`,
        ),
      )
      .limit(1);
    if (waiting) return { status: "queued" as const, period: String(waiting.payload.period), already: true };
    const [last] = await tx
      .select({ status: brainRuns.status, startedAt: brainRuns.startedAt })
      .from(brainRuns)
      .where(and(eq(brainRuns.organisationId, org), eq(brainRuns.capability, "garden"), eq(brainRuns.spaceId, space.id)))
      .orderBy(desc(brainRuns.startedAt))
      .limit(1);
    if (last?.status === "running" && now.getTime() - last.startedAt.getTime() < RUN_LEASE_MS) return refused("running", TEND_NOW_WORDS.running);
    if (last && now.getTime() - last.startedAt.getTime() < TEND_NOW_FLOOR_MS) {
      const retryAt = new Date(last.startedAt.getTime() + TEND_NOW_FLOOR_MS);
      const minutes = Math.max(1, Math.ceil((retryAt.getTime() - now.getTime()) / 60_000));
      return refused("too-soon", `The gardener tended this space less than an hour ago. Ask again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`, retryAt);
    }
    const period = `asked-${now.toISOString().slice(0, 16)}`;
    await enqueueDelivery(tx, GARDEN_JOB, { organisationId: org, spaceId: space.id, period }, { idempotencyKey: `${GARDEN_JOB}:${org}:${space.id}:${period}` });
    await tx.insert(audit).values({ id: newId("aud"), organisationId: org, actorId: admin.id, action: "brain.tend", subjectKind: "space", subjectId: space.id, detail: { period } });
    return { status: "queued" as const, period, already: false };
  });
}
