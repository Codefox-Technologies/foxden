/**
 * Library tells Arctic (H3), on `@codefox/shared/contracts/library-arctic.ts`:
 *
 * - **Which calls it asks for** (`library.calls`), after an admin changes call notes' `calls` option, by a job
 *   (`library.deliver.brain.arctic-calls`) the change enqueues in its own transaction, retried like every delivery.
 *   Arctic's answer is kept (`brain_org_settings.arctic_calls`), so the Brain screen says whether Arctic has heard it.
 * - **A page of past calls** (`library.load`, ./load.ts), with the choice as it is now, so a load never asks for more
 *   than the admin's current choice and also carries it to an Arctic that missed the first message.
 *
 * Each is one POST to Arctic's {@link ARCTIC_LIBRARY_PATH}, signed with the pair's secret, answered in the request.
 * What it cannot get is said, never guessed: not paired, unreachable, refused, or an answer that does not read.
 */
import {
  ARCTIC_LIBRARY_PATH,
  arcticCallsAnswerSchema,
  arcticLoadAnswerSchema,
  signLibraryToArctic,
  type ArcticLoadAnswer,
  type LibraryCallChoice,
} from "@codefox/shared/contracts/library-arctic.ts";
import { and, eq, inArray, sql } from "drizzle-orm";
import { arcticPeer, env, type Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { brainOrgSettings, brainSettings, jobOutbox, organisations } from "@/lib/db/schema";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { listenOptions } from "../settings";

export const ARCTIC_CALLS_JOB = "library.deliver.brain.arctic-calls" as const;

export type ArcticFailure = "not_configured" | "unreachable" | "refused" | "unreadable";
export type ArcticAsked<T> = { ok: true; answer: T } | { ok: false; why: ArcticFailure };

/** What each failure means to a person reading a screen about it. */
export const ARCTIC_WORDS: Record<ArcticFailure, string> = {
  not_configured: "This Vulpes cannot reach Arctic: it does not know Arctic's address yet, which whoever looks after the server sets.",
  unreachable: "Arctic did not answer just now.",
  refused: "Arctic refused the request: check LIBRARY_ARCTIC_SECRET on both sides.",
  unreadable: "Arctic's answer could not be read: it may be older than this Vulpes.",
};

const TIMEOUT_MS = 10_000;

export interface ArcticDeps {
  env?: Env;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

/** The organisation's choice, and when an admin last changed call notes (the epoch if never). */
async function choice(db: Db, organisationId: string): Promise<{ calls: LibraryCallChoice; setAt: string }> {
  const [row] = await db.select({ options: brainSettings.options, updatedAt: brainSettings.updatedAt }).from(brainSettings).where(and(eq(brainSettings.organisationId, organisationId), eq(brainSettings.capability, "listen")));
  return { calls: listenOptions(row?.options).calls, setAt: (row?.updatedAt ?? new Date(0)).toISOString() };
}

async function post<T>(message: Record<string, unknown>, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } }, deps: ArcticDeps): Promise<ArcticAsked<T>> {
  const peer = arcticPeer(deps.env ?? env());
  if (!peer) return { ok: false, why: "not_configured" };
  const body = JSON.stringify(message);
  let res: Response;
  try {
    res = await (deps.fetchImpl ?? fetch)(`${peer.origin}${ARCTIC_LIBRARY_PATH}`, { method: "POST", headers: signLibraryToArctic(body, peer.secret, deps.now), body, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    // Never the error itself: it can carry the URL it failed on.
    return { ok: false, why: "unreachable" };
  }
  const answer = await res.json().catch(() => undefined);
  if (res.status === 401 || res.status === 403) return { ok: false, why: "refused" };
  // Not configured is this side's fact alone (no origin or secret here); an Arctic answering 503 (deploying, or not
  // paired with Library yet) is tried again.
  if (!res.ok) return { ok: false, why: "unreachable" };
  const parsed = schema.safeParse(answer);
  return parsed.success ? { ok: true, answer: parsed.data } : { ok: false, why: "unreadable" };
}

/** Keeps what Arctic said it holds now. */
async function heard(db: Db, organisationId: string, calls: LibraryCallChoice, at: Date): Promise<void> {
  const set = { arcticCalls: calls, arcticCallsAt: at };
  await db.insert(brainOrgSettings).values({ organisationId, ...set }).onConflictDoUpdate({ target: brainOrgSettings.organisationId, set });
}

/**
 * The hourly brain sweep's repair (H3): Arctic's copy of an admin's choice can drift from the setting (a message that
 * never arrived, Arctic's row lost or restored from a backup), and nothing else would mend it. While Arctic is paired,
 * an organisation whose setting differs from what Arctic last confirmed is told again, and one asking for every
 * matched call is told again each hour anyway, since only telling finds out that Arctic lost its row.
 *
 * - **Never for an organisation nobody chose for.** No admin ever set `calls` and Arctic never confirmed anything: an
 *   upgrade sends Arctic nothing until an admin acts.
 * - **One at a time, one try each.** Nothing is queued while a tell for the organisation is still waiting or retrying,
 *   and a sweep's tell is tried once: the next hour's sweep is its retry, so an Arctic that never answers costs one
 *   job an hour, never a pile.
 *
 * Answers how many were queued.
 */
export async function sweepArcticCalls(db: Db, now = new Date(), e: Env = env()): Promise<number> {
  if (!arcticPeer(e)) return 0;
  const rows = await db
    .select({ organisationId: organisations.id, options: brainSettings.options, heard: brainOrgSettings.arcticCalls })
    .from(organisations)
    .leftJoin(brainSettings, and(eq(brainSettings.organisationId, organisations.id), eq(brainSettings.capability, "listen")))
    .leftJoin(brainOrgSettings, eq(brainOrgSettings.organisationId, organisations.id));
  const hour = now.toISOString().slice(0, 13);
  let queued = 0;
  for (const r of rows) {
    const chosen = r.options !== null && "calls" in r.options;
    if (!chosen && r.heard === null) continue;
    const calls = listenOptions(r.options).calls;
    if (r.heard === calls && calls !== "matched") continue;
    const [pending] = await db
      .select({ id: jobOutbox.id })
      .from(jobOutbox)
      .where(and(eq(jobOutbox.kind, ARCTIC_CALLS_JOB), sql`${jobOutbox.payload}->>'organisationId' = ${r.organisationId}`, inArray(jobOutbox.status, ["pending", "running", "failed"])))
      .limit(1);
    if (pending) continue;
    if (await enqueueDelivery(db, ARCTIC_CALLS_JOB, { organisationId: r.organisationId }, { idempotencyKey: `${ARCTIC_CALLS_JOB}:${r.organisationId}:sweep:${hour}`, maxAttempts: 1 })) queued++;
  }
  return queued;
}

/** Tells Arctic the organisation's choice. The job's handler: a refusal or an outage throws, so the job is tried again. */
export async function tellArcticCalls(db: Db, organisationId: string, deps: ArcticDeps = {}): Promise<ArcticAsked<{ calls: LibraryCallChoice }>> {
  const now = deps.now ?? (() => new Date());
  const asked = await post({ type: "library.calls", orgId: organisationId, ...(await choice(db, organisationId)) }, arcticCallsAnswerSchema, deps);
  if (asked.ok) await heard(db, organisationId, asked.answer.calls, now());
  return asked;
}

/** One page of past calls, or a count (`dryRun`), for the organisation's choice as it is now. */
export async function askArcticLoad(
  db: Db,
  organisationId: string,
  page: { since: string | null; after: string | null; limit: number; dryRun: boolean },
  deps: ArcticDeps = {},
): Promise<ArcticAsked<ArcticLoadAnswer> & { calls: LibraryCallChoice }> {
  const now = deps.now ?? (() => new Date());
  const c = await choice(db, organisationId);
  const asked = await post({ type: "library.load", orgId: organisationId, ...c, ...page }, arcticLoadAnswerSchema, deps);
  if (asked.ok) await heard(db, organisationId, asked.answer.calls, now());
  return { ...asked, calls: c.calls };
}
