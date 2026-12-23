import { and, eq, inArray, sql } from "drizzle-orm";
import { SUITE_EVENT_VERSION, validateSuiteEvent, type SuiteEvent } from "@codefox/shared/contracts/suite-events.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { callFacts, callListPut } from "@codefox/shared/suite/growth-messages.ts";
import {
  GROWTH_CALLS_MAX,
  type GrowthCallListRequest,
  type GrowthCallListResponse,
  type GrowthCallsRequest,
  type GrowthCallsResponse,
} from "@codefox/shared/contracts/growth-cape.ts";
import type { Db, DbOrTx } from "@/lib/db/client";
import { contacts, enrolments, enrolmentSteps, prospectReasons, sequences, sequenceVersions } from "@/lib/db/schema";
import { enqueueChainOnBoot, enqueueJob, enqueueNextRun } from "@/lib/jobs/service";
import type { CallStep } from "../definition";
import { capeLink, practiceCallsDue, practiceCapeFetch, practiceSeeding, recordPracticeCall } from "../practice-cape";
import { CALL_WORDS } from "../words";
import { moveOn } from "./advance";
import { stopFor, type StopResult } from "./stop";

/**
 * Cape's admission decides every dial: Growth applies no call rule of its own, and its request never carries a
 * number.
 * - Cape asks `enrolment.active` before each dial, so a person stopped is never called while their removal is on
 * its way.
 * - A call's outcome is read by its flags: an opt-out withdraws the person's call steps, a contact stops the
 * enrolment, anything else lets the sequence go on.
 * - The call's length is asked once and kept; the caller's note is asked for as the person reading, and never kept.
 */

export const CAPE_SYNC_MS = 30_000;

export async function enqueueCapeSyncOnBoot(dbx: DbOrTx): Promise<void> {
  await enqueueChainOnBoot(dbx, "outbound.cape_sync", "outbound.cape_sync:boot");
}

/** In the stop's transaction: a pass of the sync now, never a call inside the transaction. */
export async function capeAfterStop(tx: DbOrTx, stop: StopResult): Promise<void> {
  if (!stop.withdrawn.some((w) => w.kind === "call")) return;
  await enqueueJob(tx, "outbound.cape_sync", { once: true }, { idempotencyKey: `outbound.cape_sync:stop:${stop.at.toISOString().slice(0, 16)}` });
}

type Fetch = typeof fetch;
let fetchForTests: Fetch | null = null;
export function setCapeFetchForTests(f: Fetch | null): void {
  fetchForTests = f;
}

/** Null when Cape is not linked or did not answer. */
async function askCape(body: GrowthCallListRequest, at: Date): Promise<GrowthCallListResponse | null> {
  const peer = capeLink();
  if (!peer) return null;
  const r = await askPeer(callListPut, body, { from: "growth", to: "cape", peer, timeoutMs: 15_000, fetchImpl: peer.practice ? practiceCapeFetch(peer.practice, at) : (fetchForTests ?? undefined) });
  return r.ok ? r.data : null;
}

/**
 * `"not_offered"` when Cape is older than the door (404), so nothing more is asked about those calls; null when it is
 * not linked or did not answer.
 */
export async function askCapeCalls(body: GrowthCallsRequest, at: Date, timeoutMs = 15_000): Promise<GrowthCallsResponse | "not_offered" | null> {
  const peer = capeLink();
  if (!peer) return null;
  const r = await askPeer(callFacts, body, { from: "growth", to: "cape", peer, timeoutMs, fetchImpl: peer.practice ? practiceCapeFetch(peer.practice, at) : (fetchForTests ?? undefined) });
  if (!r.ok && r.why === "status" && (r.status === 404 || r.status === 405)) return "not_offered";
  return r.ok ? r.data : null;
}

/**
 * As Growth itself, never a note. `outcome.length_asked` marks it asked, so a call Cape will not speak of is not
 * asked again; Cape not answering is asked again at the next pass. Only the rows this Cape holds.
 */
async function fillCallLengths(db: Db, practice: boolean, now: Date): Promise<number> {
  const rows = (await db.execute(sql`SELECT id, enrolment_id, outcome ->> 'call_id' AS call_id FROM enrolment_steps
    WHERE kind = 'call' AND state = 'done' AND outcome ? 'call_id' AND NOT outcome ? 'length_asked'
      AND coalesce((outcome -> 'cape' ->> 'practice') = 'true', false) = ${practice}
    ORDER BY done_at LIMIT ${GROWTH_CALLS_MAX}`)) as unknown as Array<{ id: string; enrolment_id: string; call_id: string }>;
  if (!rows.length) return 0;
  const answer = await askCapeCalls({ viewerEmail: null, calls: rows.map((r) => ({ callId: r.call_id, ref: r.enrolment_id })) }, now);
  if (answer === null) return 0;
  const told = new Map(answer === "not_offered" ? [] : answer.calls.map((c) => [c.callId, c.durationSec]));
  let timed = 0;
  for (const r of rows) {
    const sec = told.get(r.call_id);
    const add = { length_asked: now.toISOString(), ...(typeof sec === "number" ? { duration_sec: sec } : {}) };
    await db.execute(sql`UPDATE enrolment_steps SET outcome = outcome || ${JSON.stringify(add)}::jsonb WHERE id = ${r.id}`);
    if (typeof sec === "number") timed++;
  }
  return timed;
}

function noteFor(reason: string | null, thread: { subject: string } | null, step: CallStep): string {
  return [reason ? `Why now: ${reason}` : null, thread ? `Emailed: ${thread.subject}` : null, step.note || null].filter(Boolean).join("\n").slice(0, 1000);
}

export async function runCapeSync(db: Db, jobId: string | null, now: Date = new Date()): Promise<{ added: number; refused: number; removed: number; waiting: number }> {
  if (jobId) await enqueueNextRun(db, "outbound.cape_sync", jobId, new Date(now.getTime() + CAPE_SYNC_MS));
  const out = { added: 0, refused: 0, removed: 0, waiting: 0 };
  const link = capeLink();
  // The demo's seed is writing the practice Cape's story: this pass leaves it alone.
  if (link?.practice && practiceSeeding(link.practice)) return out;
  // A row the practice Cape holds, with the practice Cape off: nothing is asked of any Cape about it.
  if (!link?.practice) {
    await db.execute(sql`UPDATE enrolment_steps SET skip_reason = ${CALL_WORDS.practiceOff}
      WHERE kind = 'call' AND state = 'open' AND (outcome -> 'cape' ->> 'practice') = 'true' AND skip_reason IS DISTINCT FROM ${CALL_WORDS.practiceOff}`);
  }
  // Off: the steps wait, each saying why, and nothing is asked.
  if (!link) {
    await db.update(enrolmentSteps).set({ skipReason: CALL_WORDS.notLinked }).where(and(eq(enrolmentSteps.kind, "call"), eq(enrolmentSteps.state, "due")));
    return out;
  }
  // Taken off first: a stop always wins over an add. A practice row never goes to a real Cape, a real one never to the
  // practice Cape.
  const gone = (await db.execute(sql`SELECT id, enrolment_id, outcome FROM enrolment_steps
    WHERE kind = 'call' AND state IN ('withdrawn', 'done', 'skipped') AND outcome ? 'cape' AND NOT (outcome -> 'cape' ? 'removed')
      AND coalesce((outcome -> 'cape' ->> 'practice') = 'true', false) = ${link.practice !== null} LIMIT 200`)) as unknown as Array<{ id: string; enrolment_id: string; outcome: Record<string, unknown> }>;
  for (const g of gone) {
    const answer = await askCape({ op: "remove", ref: g.enrolment_id, why: "stopped" }, now);
    if (!answer?.ok) continue;
    await db.execute(sql`UPDATE enrolment_steps SET outcome = jsonb_set(outcome, '{cape,removed}', to_jsonb(${now.toISOString()}::text)) WHERE id = ${g.id}`);
    out.removed++;
  }
  const due = await db
    .select({ step: enrolmentSteps, enrolment: enrolments, sequenceName: sequences.name, definition: sequenceVersions.definition, zone: sequences.timeZone })
    .from(enrolmentSteps)
    .innerJoin(enrolments, eq(enrolments.id, enrolmentSteps.enrolmentId))
    .innerJoin(sequences, eq(sequences.id, enrolments.sequenceId))
    .innerJoin(sequenceVersions, eq(sequenceVersions.id, enrolments.versionId))
    .where(and(eq(enrolmentSteps.kind, "call"), eq(enrolmentSteps.state, "due"), eq(enrolments.state, "active"), eq(sequences.state, "live"), sql`${enrolmentSteps.dueAt} <= ${now.toISOString()}::timestamptz`))
    .limit(100);
  for (const d of due) {
    const step = d.definition.steps.find((s): s is CallStep => s.id === d.step.stepId && s.kind === "call");
    const [person] = d.enrolment.contactId ? await db.select({ fennec: contacts.fennecContactId, first: contacts.firstName, last: contacts.lastName, company: contacts.company, email: contacts.email }).from(contacts).where(eq(contacts.id, d.enrolment.contactId)) : [];
    if (!step || !person) continue;
    // No Fennec contact: Cape has no number for them.
    if (!person.fennec) {
      await settle(db, d, { refused: CALL_WORDS.notInFennec }, now);
      out.refused++;
      continue;
    }
    const [reason] = d.enrolment.reasonId ? await db.select({ words: prospectReasons.words }).from(prospectReasons).where(eq(prospectReasons.id, d.enrolment.reasonId)) : [];
    const position = d.definition.steps.filter((s) => s.kind === "call").findIndex((s) => s.id === step.id) + 1;
    const answer = await askCape({
      op: "add",
      sequenceId: d.enrolment.sequenceId,
      stepId: step.id,
      listName: CALL_WORDS.listName(d.sequenceName, position),
      ref: d.enrolment.id,
      fennecContactId: person.fennec,
      name: [person.first, person.last].filter(Boolean).join(" ") || person.email,
      company: person.company,
      note: noteFor(d.enrolment.frozen.reason ?? reason?.words ?? null, d.enrolment.thread, step),
    }, now);
    if (!answer) {
      await db.update(enrolmentSteps).set({ skipReason: CALL_WORDS.capeDown }).where(eq(enrolmentSteps.id, d.step.id));
      out.waiting++;
      continue;
    }
    if (!answer.ok) {
      await settle(db, d, { refused: answer.words }, now);
      out.refused++;
      continue;
    }
    await settle(db, d, { cape: { list: answer.listId, lead: answer.leadId, ...(link.practice ? { practice: true } : {}) } }, now);
    out.added++;
  }
  if (link.practice) await runPracticeCalls(db, link.practice, now);
  await fillCallLengths(db, link.practice !== null, now);
  return out;
}

/** Read by the same handler as Cape's own event. */
export async function runPracticeCalls(db: Db, dir: string, now: Date): Promise<number> {
  let made = 0;
  for (const due of practiceCallsDue(dir, now)) {
    if (!(await enrolmentStillIn(db, due.ref))) {
      recordPracticeCall(dir, due.ref, { refused: "not_in", at: due.at.toISOString() });
      continue;
    }
    const callId = `call_practice_${due.lead.leadId.replace(/^lead_practice_/, "")}`;
    const checked = validateSuiteEvent({
      v: SUITE_EVENT_VERSION,
      id: `evt_${callId}`,
      type: "cape.call.wrapped",
      product: "cape",
      occurredAt: due.at.toISOString(),
      orgId: null,
      subject: { callId },
      data: { campaignId: null, leadRef: due.ref, outcome: { key: due.call.key, category: due.call.category, flags: { optOut: due.call.optOut, contact: due.call.contact } } },
    });
    if (!checked.ok) throw new Error(`the practice Cape's wrap-up: ${checked.error}`);
    await callWrapped(db, checked.event, due.at);
    recordPracticeCall(dir, due.ref, { call: { callId, at: due.at.toISOString(), key: due.call.key, category: due.call.category, durationSec: due.call.durationSec, note: due.call.note, ...(due.call.agent ? { agent: due.call.agent } : {}) } });
    made++;
  }
  return made;
}

async function settle(db: Db, d: { step: { id: string }; enrolment: { id: string; stepId: string | null; region: string }; definition: { steps: Array<{ id: string }> } & Parameters<typeof moveOn>[2]; zone: string }, what: { cape: { list: string | null; lead: string | null; practice?: true } } | { refused: string }, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const [still] = await tx.select({ state: enrolmentSteps.state, outcome: enrolmentSteps.outcome }).from(enrolmentSteps).where(eq(enrolmentSteps.id, d.step.id)).for("update");
    if (still?.state !== "due") {
      // Stopped while Cape was adding the row: Cape keeps it all the same, so it is recorded for the next pass to remove.
      if (still && "cape" in what) await tx.update(enrolmentSteps).set({ outcome: { ...(still.outcome ?? {}), cape: what.cape } }).where(eq(enrolmentSteps.id, d.step.id));
      return;
    }
    if ("cape" in what) await tx.update(enrolmentSteps).set({ state: "open", outcome: { cape: what.cape }, skipReason: null }).where(eq(enrolmentSteps.id, d.step.id));
    else await tx.update(enrolmentSteps).set({ state: "skipped", skipReason: what.refused.slice(0, 500), doneAt: now, doneVia: "system" }).where(eq(enrolmentSteps.id, d.step.id));
    await moveOn(tx, d.enrolment, d.definition, d.zone, now);
  });
}

/** Anything but an active enrolment (stopped, finished, paused, unknown) is no. */
export async function enrolmentStillIn(dbx: DbOrTx, ref: string): Promise<boolean> {
  const [row] = await dbx.select({ state: enrolments.state }).from(enrolments).where(eq(enrolments.id, ref));
  return row?.state === "active";
}

/** The built-in set's codes, read only for an event that carries no flags. */
const CONVERSATION = new Set(["interested", "not_interested", "call_back_later"]);
const DO_NOT_CALL = "do_not_call";

/** Once per call: a repeat finds the step done already. Do not call is about calls: email goes on. */
export async function callWrapped(db: Db, event: SuiteEvent, now: Date = new Date()): Promise<"stopped" | "withdrawn" | "noted" | "ignored"> {
  const data = event.data as { leadRef: string | null; outcome: { key: string; category: string; flags?: { optOut: boolean; contact: boolean } } };
  if (!data.leadRef) return "ignored";
  // By what the outcome means in its set (a tenant's own set names its outcomes as it likes), else the built-in codes.
  const optOut = data.outcome.flags ? data.outcome.flags.optOut : data.outcome.key === DO_NOT_CALL;
  const talked = data.outcome.flags ? data.outcome.flags.contact && !data.outcome.flags.optOut : CONVERSATION.has(data.outcome.key);
  return db.transaction(async (tx) => {
    const [e] = await tx.select().from(enrolments).where(eq(enrolments.id, data.leadRef!)).for("update");
    if (!e) return "ignored";
    const outcome = { call: data.outcome.key, category: data.outcome.category, call_id: (event.subject as { callId: string }).callId };
    await tx.execute(sql`UPDATE enrolment_steps SET state = 'done', done_at = ${now.toISOString()}::timestamptz, done_via = 'system',
        outcome = coalesce(outcome, '{}'::jsonb) || ${JSON.stringify(outcome)}::jsonb
      WHERE enrolment_id = ${e.id} AND kind = 'call' AND state = 'open'`);
    if (optOut) {
      const withdrawn = await tx
        .update(enrolmentSteps)
        .set({ state: "withdrawn", skipReason: "do_not_call" })
        .where(and(eq(enrolmentSteps.enrolmentId, e.id), eq(enrolmentSteps.kind, "call"), inArray(enrolmentSteps.state, ["due", "open"])))
        .returning({ id: enrolmentSteps.id, enrolmentId: enrolmentSteps.enrolmentId, kind: enrolmentSteps.kind });
      if (withdrawn.length) await capeAfterStop(tx, { reason: "rule", at: now, by: { userId: null, via: "system" }, stopped: [], withdrawn });
      return "withdrawn";
    }
    if (talked && (e.state === "active" || e.state === "paused" || e.state === "waiting")) {
      await stopFor(tx, { enrolmentId: e.id }, "talked", { userId: null, via: "system" }, { at: now });
      return "stopped";
    }
    return "noted";
  });
}
