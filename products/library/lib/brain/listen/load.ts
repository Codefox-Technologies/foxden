/**
 * Loading past calls: Arctic sends again what call notes' `calls` option covers, and each is filed exactly
 * as a live one, so a call already here is a duplicate.
 * - Only an admin starts a load; no migration, upgrade or sweep does.
 * - Counted first (`countPastCalls`), and only a `counted` load can be started.
 * - Each run asks for at most {@link LOAD_PAGE} calls after the cursor and queues the next {@link
 * LOAD_GAP_MS} later, so the lane files one page before the next arrives.
 * - Resumable: a run that died after Arctic queued its page asks for the same page again, which is
 * deduped. A stopped load stays stopped.
 */
import { exportableEmail } from "@codefox/shared/contracts/events.ts";
import type { FennecPlacementAnswer } from "@codefox/shared/contracts/library-fennec.ts";
import type { ArcticLoadAnswer } from "@codefox/shared/contracts/library-arctic.ts";
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { env, fennecPeer, type Env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { audit, brainCallLoads, spaces, users, type BrainCallLoadStatus, type CallsWithoutSpace } from "@/lib/db/schema";
import { placeContacts, type Looked } from "@/lib/integrations/fennec/lookup";
import { companyType } from "@/lib/spaces/types";
import { newId } from "@/lib/ids";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import type { Viewer } from "@/lib/spaces/access";
import { whyOff, type BrainWords, type ListenOptions } from "../settings";
import { SPACES_PER_DAY } from "./company-space";
import { ARCTIC_WORDS, askArcticLoad, type ArcticDeps } from "./arctic";

export const LOAD_JOB = "library.deliver.brain.load" as const;
const LOAD_PAGE = 25;
const LOAD_GAP_MS = 2 * 60_000;

export class LoadRefused extends Error {}

export interface LoadView {
  id: string;
  status: BrainCallLoadStatus;
  since: string | null;
  calls: "shared" | "matched";
  total: number;
  sent: number;
  pages: number;
  reason: string | null;
  createdAt: Date;
  finishedAt: Date | null;
  /** What the count found of the calls whose company has no space here, or null for a load counted before it. */
  withoutSpace: CallsWithoutSpace | null;
}

export const LOAD_REASON_WORDS: Record<string, string> = {
  stopped: "A manager stopped it.",
  "switched-off": "Call notes were switched off, so nothing it sent would be kept.",
  "arctic-not-configured": ARCTIC_WORDS.not_configured,
  "arctic-refused": ARCTIC_WORDS.refused,
  "arctic-unreachable": "Arctic did not answer, after every try.",
  "arctic-unreadable": ARCTIC_WORDS.unreadable,
};

const view = (r: typeof brainCallLoads.$inferSelect): LoadView => ({ id: r.id, status: r.status, since: r.since, calls: r.calls, total: r.total, sent: r.sent, pages: r.pages, reason: r.reason, createdAt: r.createdAt, finishedAt: r.finishedAt, withoutSpace: r.withoutSpace ?? null });

/** How many sets of a dry run's addresses are asked of Fennec at once. */
const PLACE_AT_ONCE = 5;

/**
 * Arctic's dry run and every Fennec lookup together: well inside the 55 s Admin's gateway gives an MCP
 * call. What it has not reached by then is answered as not known.
 */
const COUNT_DEADLINE_MS = 30_000;

const WITHOUT_SPACE_UNKNOWN: Record<string, string> = {
  arctic: "Arctic did not say who was on the calls (it is older than this Vulpes), so how many have a company with no space here is not known.",
  unreadable: "Arctic's list of who was on the calls could not be read, so how many have a company with no space here is not known.",
  fennec: "Fennec is not paired, so nobody can say whose company each call is.",
};

/**
 * Numbers only are kept: never an address, a company or a call. An address `exportableEmail` would not
 * take is left out and counted. Fennec's first refusal or silence stops the asking, and so does the
 * deadline; the calls not asked about are not `checked`, and the words say "at least".
 */
async function callsWithoutSpace(db: Db, organisationId: string, answer: ArcticLoadAnswer, place: NonNullable<CountDeps["place"]>, deadline: number): Promise<CallsWithoutSpace> {
  if (answer.people === null || answer.looked === null) return { unknown: "unreadable" };
  if (answer.people === undefined || answer.looked === undefined) return { unknown: "arctic" };
  const type = await companyType(db, organisationId);
  const linked = new Set(
    type ? (await db.select({ id: spaces.linkedRecordId }).from(spaces).where(and(eq(spaces.organisationId, organisationId), eq(spaces.typeId, type.id), isNotNull(spaces.linkedRecordId)))).map((r) => r.id!) : [],
  );
  let dropped = 0;
  const sets = answer.people.map((s) => {
    const emails = [...new Set(s.emails.map((e) => exportableEmail(e)).filter((e): e is string => !!e))];
    dropped += s.emails.length - emails.length;
    return { emails, calls: s.calls };
  });
  let unasked = 0;
  let calls = 0;
  let only = 0;
  let stopped: "fennec" | "deadline" | undefined;
  const companies = new Set<string>();
  for (let i = 0; i < sets.length; i += PLACE_AT_ONCE) {
    const batch = sets.slice(i, i + PLACE_AT_ONCE);
    const left = deadline - Date.now();
    if (stopped || left <= 0) {
      stopped ??= "deadline";
      unasked += batch.reduce((t, x) => t + (x.emails.length ? x.calls : 0), 0);
      continue;
    }
    const placed = await Promise.all(batch.map((x) => (x.emails.length ? place(organisationId, x.emails, { timeoutMs: left }) : Promise.resolve({ ok: true as const, answer: { companies: [] } }))));
    for (const [j, got] of placed.entries()) {
      const set = batch[j]!;
      if (!got.ok) {
        if (got.why === "not_configured") return { unknown: "fennec" };
        stopped = "fennec";
        unasked += set.calls;
        continue;
      }
      const without = got.answer.companies.filter((c) => !linked.has(c.id));
      if (!without.length) continue;
      calls += set.calls;
      if (without.length === got.answer.companies.length) only += set.calls;
      for (const c of without) companies.add(c.id);
    }
  }
  return { checked: Math.max(0, answer.looked - unasked), calls, only, companies: companies.size, ...(dropped ? { dropped } : {}), ...(stopped ? { stopped } : {}) };
}

/** Never less than what happens: where not every call was checked, the numbers are "at least". */
export function withoutSpaceWords(ws: CallsWithoutSpace, total: number, words: BrainWords, listen: Pick<ListenOptions, "makeSpaces" | "waitingDays" | "unmatchedSpaceId">): { head: string; off: string; on: string; now: "off" | "on" } | { unknown: string } {
  if ("unknown" in ws) return { unknown: WITHOUT_SPACE_UNKNOWN[ws.unknown] ?? ws.unknown };
  const all = ws.checked >= total;
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const atLeast = all ? "" : "at least ";
  const why = ws.stopped === "fennec" ? " (Fennec stopped answering, so the rest could not be told)" : ws.stopped === "deadline" ? " (there was no time to ask about the rest)" : "";
  const of = all ? `Of the ${n(total, "call", "calls")}, ` : `Of the ${total} calls, only ${ws.checked} could be asked about${why}. Among those, `;
  const dropped = ws.dropped ? ` ${n(ws.dropped, "address Arctic named was", "addresses Arctic named were")} not an address and left out, as a live call leaves them out.` : "";
  const head = `${of}${n(ws.calls, "has", "have")} someone Fennec files under a company with no ${words.space} here (${n(ws.companies, "company", "companies")}).${dropped}`;
  const elsewhere = ws.calls - ws.only;
  return {
    now: listen.makeSpaces ? "on" : "off",
    head,
    off: `With "A ${words.space} for a company with none" off, ${atLeast}${n(ws.only, "of them waits", "of them wait")} for a ${words.space} to be made or linked${listen.unmatchedSpaceId ? " (one shared with the organisation goes to the space for calls with no company)" : ""} and ${ws.only === 1 && all ? "is" : "are"} forgotten after ${listen.waitingDays} days${elsewhere ? `; ${n(elsewhere, "more is", "more are")} filed only in the spaces of their other companies` : ""}.`,
    on: all
      ? `With it on, the brain makes up to ${n(ws.companies, `${words.space}`, `${words.space}s`)} (at most ${SPACES_PER_DAY} a day; the rest wait their turn) and files those calls there, where every reader of each new space can read them.`
      : `With it on, the brain makes at least ${n(ws.companies, `${words.space}`, `${words.space}s`)} among the ${ws.checked} calls checked, and more for the calls that could not be (at most ${SPACES_PER_DAY} a day; the rest wait their turn), and files those calls there, where every reader of each new space can read them.`,
  };
}

export interface CountDeps extends ArcticDeps {
  place?: (organisationId: string, emails: string[], opts?: { timeoutMs?: number }) => Promise<Looked<FennecPlacementAnswer>>;
}

async function mayLoad(db: DbOrTx, by: Viewer): Promise<void> {
  const [me] = await db.select({ kind: users.kind, role: users.role }).from(users).where(and(eq(users.id, by.id), eq(users.organisationId, by.organisationId)));
  if (me?.kind !== "person" || me.role !== "admin") throw new LoadRefused("Only a manager, a person, loads past calls.");
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export async function latestLoad(db: Db, organisationId: string): Promise<LoadView | null> {
  const [row] = await db.select().from(brainCallLoads).where(eq(brainCallLoads.organisationId, organisationId)).orderBy(desc(brainCallLoads.createdAt)).limit(1);
  return row ? view(row) : null;
}

/** The dry run: Arctic says how many it would send, nothing is sent, and the count is kept for a person to start. */
export async function countPastCalls(db: Db, by: Viewer, since: string | null, deps: CountDeps = {}): Promise<LoadView> {
  await mayLoad(db, by);
  const { organisationId } = by;
  if (since !== null && (!DAY.test(since) || Number.isNaN(Date.parse(`${since}T00:00:00Z`)))) throw new LoadRefused("since is a day, YYYY-MM-DD.");
  const deadline = Date.now() + COUNT_DEADLINE_MS;
  const [running] = await db.select({ id: brainCallLoads.id }).from(brainCallLoads).where(and(eq(brainCallLoads.organisationId, organisationId), eq(brainCallLoads.status, "running")));
  if (running) throw new LoadRefused("Past calls are loading already: stop that load first.");
  const asked = await askArcticLoad(db, organisationId, { since, after: null, limit: 1, dryRun: true }, deps);
  if (!asked.ok) throw new LoadRefused(ARCTIC_WORDS[asked.why]);
  const withoutSpace = !fennecPeer() && !deps.place ? { unknown: "fennec" } : await callsWithoutSpace(db, organisationId, asked.answer, deps.place ?? ((org, emails, opts) => placeContacts(org, emails, opts)), deadline);
  return db.transaction(async (tx) => {
    // A count replaces the one before it that nobody started.
    await tx.delete(brainCallLoads).where(and(eq(brainCallLoads.organisationId, organisationId), eq(brainCallLoads.status, "counted")));
    const [row] = await tx.insert(brainCallLoads).values({ id: newId("bcl"), organisationId, status: "counted", since, calls: asked.answer.calls, total: asked.answer.count, countedBy: by.id, withoutSpace }).returning();
    await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId: by.id, action: "brain.load_counted", subjectKind: "organisation", subjectId: organisationId, detail: { load: row!.id, since, calls: row!.calls, total: row!.total, withoutSpace } });
    return view(row!);
  });
}

/** A person starts a load they counted. Answers it running (or done at once, with nothing to send). */
export async function startLoad(db: DbOrTx, by: Viewer, loadId: string): Promise<LoadView> {
  await mayLoad(db, by);
  const { organisationId } = by;
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(brainCallLoads).where(and(eq(brainCallLoads.id, loadId), eq(brainCallLoads.organisationId, organisationId))).for("update");
    // Started already (a retry): it is answered as it is. A stopped or failed one is counted again, from the start.
    if (row && (row.status === "running" || row.status === "done")) return view(row);
    if (!row || row.status !== "counted") throw new LoadRefused("Count the past calls first: a load starts from its count.");
    const now = new Date();
    const empty = row.total === 0;
    const [started] = await tx
      .update(brainCallLoads)
      .set({ status: empty ? "done" : "running", startedBy: by.id, updatedAt: now, finishedAt: empty ? now : null })
      .where(eq(brainCallLoads.id, loadId))
      .returning();
    if (!empty) await enqueueDelivery(tx, LOAD_JOB, { organisationId, loadId, page: 1 }, { idempotencyKey: `${LOAD_JOB}:${loadId}:1` });
    await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId: by.id, action: "brain.load_started", subjectKind: "organisation", subjectId: organisationId, detail: { load: loadId, total: row.total } });
    return view(started!);
  });
}

/** Stops the organisation's load (or drops a count nobody started). Answers it, or null when there was none. */
export async function stopLoad(db: DbOrTx, by: Viewer): Promise<LoadView | null> {
  await mayLoad(db, by);
  const { organisationId } = by;
  const now = new Date();
  const [row] = await db
    .update(brainCallLoads)
    .set({ status: "stopped", reason: "stopped", updatedAt: now, finishedAt: now })
    .where(and(eq(brainCallLoads.organisationId, organisationId), inArray(brainCallLoads.status, ["counted", "running"])))
    .returning();
  if (!row) return null;
  await db.insert(audit).values({ id: newId("aud"), organisationId, actorId: by.id, action: "brain.load_stopped", subjectKind: "organisation", subjectId: organisationId, detail: { load: row.id, sent: row.sent } });
  return view(row);
}

async function finish(db: Db, loadId: string, page: number, status: "done" | "stopped" | "failed", reason: string | null): Promise<void> {
  const now = new Date();
  await db
    .update(brainCallLoads)
    .set({ status, reason, updatedAt: now, finishedAt: now })
    .where(and(eq(brainCallLoads.id, loadId), eq(brainCallLoads.status, "running"), eq(brainCallLoads.pages, page - 1)));
}

/**
 * A page already run (its job taken over after a restart) or a load no longer running does nothing. An
 * outage throws, so the job is tried again; on its last try the load fails, saying why.
 */
export async function runLoadPage(db: Db, organisationId: string, loadId: string, page: number, deps: ArcticDeps & { env?: Env; lastAttempt?: boolean } = {}): Promise<"next" | "done" | "skipped" | "stopped" | "failed"> {
  const [row] = await db.select().from(brainCallLoads).where(and(eq(brainCallLoads.id, loadId), eq(brainCallLoads.organisationId, organisationId)));
  if (!row || row.status !== "running" || row.pages >= page) return "skipped";
  if (await whyOff(db, organisationId, "listen", null, deps.env ?? env())) {
    await finish(db, loadId, page, "stopped", "switched-off");
    return "stopped";
  }
  const asked = await askArcticLoad(db, organisationId, { since: row.since, after: row.cursor, limit: LOAD_PAGE, dryRun: false }, deps);
  if (!asked.ok) {
    const reason = `arctic-${asked.why.replace(/_/g, "-")}`;
    if (asked.why === "unreachable" && !deps.lastAttempt) throw new Error(`Arctic did not answer page ${page} of load ${loadId}`);
    await finish(db, loadId, page, "failed", reason);
    return "failed";
  }
  const a = asked.answer;
  const done = a.done || a.queued === 0;
  return db.transaction(async (tx) => {
    const now = new Date();
    const [moved] = await tx
      .update(brainCallLoads)
      .set({ sent: row.sent + a.queued, cursor: a.cursor, pages: page, updatedAt: now, ...(done ? { status: "done" as const, finishedAt: now } : {}) })
      .where(and(eq(brainCallLoads.id, loadId), eq(brainCallLoads.status, "running"), eq(brainCallLoads.pages, page - 1)))
      .returning({ id: brainCallLoads.id });
    // Stopped, or this page run by another taker meanwhile: what Arctic queued is filed as live calls are, and no more.
    if (!moved) return "skipped" as const;
    if (done) return "done" as const;
    await enqueueDelivery(tx, LOAD_JOB, { organisationId, loadId, page: page + 1 }, { idempotencyKey: `${LOAD_JOB}:${loadId}:${page + 1}`, runAt: new Date(now.getTime() + LOAD_GAP_MS) });
    return "next" as const;
  });
}
