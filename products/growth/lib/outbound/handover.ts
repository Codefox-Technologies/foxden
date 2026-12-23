import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  type FennecEnrolRequest,
  type FennecSequenceAddRequest,
  type FennecSequenceAddResponse,
  type FennecStopRequest,
  type GrowthHandedSequence,
  type GrowthSequencesResponse,
} from "@codefox/shared/contracts/growth-fennec.ts";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { contacts, enrolments, fennecDeals, jobOutbox, prospects, sequences, users, type SequenceRow, type SequenceVersionRow } from "@/lib/db/schema";
import { askFennec, type Asked } from "@/lib/fennec/client";
import { sequencesHandOver, sequencesRead } from "@codefox/shared/suite/fennec-growth-messages.ts";
import { readBeforeSend } from "@/lib/fennec/gate";
import { readFennec } from "@/lib/fennec/mirror";
import { contactFromFennec, fennecActor, growthUrl } from "@/lib/fennec/person";
import { PERSON_WORDS, TROUBLE_COPY } from "@/lib/fennec/words";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { tellManagers } from "@/lib/notifications/tell";
import { admitBatch, type AdmitPerson } from "./admit";
import { readDefinition, SEQUENCE_LIMITS, type SequenceDefinition } from "./definition";
import { addToSequence, startedToday } from "./enrol";
import { stopFor } from "./engine/stop";
import { enrolmentPrint, type EnrolmentSeen } from "./fingerprint";
import { enrolmentsStarted } from "./events";
import { ruleFor } from "./rules/store";
import { defaultMailboxes, insertSequence } from "./sequences";
import { HANDOVER_COPY, HELD_WORDS } from "./words";

/**
 * Each of Fennec's sequences arrives as a draft, and each active person as an enrolment waiting for a person's Start
 * (`held_by: 'handover'`), at the step they were at with its date kept. The Start lets each through the same
 * admission as anyone, within the daily limit.
 */

const FIELDS: Readonly<Record<string, string>> = {
  firstname: "{{first_name|there}}",
  first_name: "{{first_name|there}}",
  lastname: "{{last_name|}}",
  last_name: "{{last_name|}}",
  company: "{{company|your company}}",
  companyname: "{{company|your company}}",
  company_name: "{{company|your company}}",
  jobtitle: "{{title|your role}}",
  title: "{{title|your role}}",
  job_title: "{{title|your role}}",
  sendername: "{{sender_name}}",
  sender_name: "{{sender_name}}",
  senderfirstname: "{{sender_first_name}}",
};

/** A variable Growth has no field for is left as written, so the draft's check lists it. */
export function convertFields(text: string): { text: string; unknown: string[] } {
  const unknown = new Set<string>();
  const out = text.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_.]*)\s*\}\}/g, (whole, name: string) => {
    const field = FIELDS[name.toLowerCase()];
    if (field) return field;
    unknown.add(name);
    return whole;
  });
  return { text: out, unknown: [...unknown] };
}

/** Waits in business days, the first a new thread. */
export function draftFromFennec(seq: GrowthHandedSequence, mailboxIds: string[]): { definition: SequenceDefinition; unknown: string[] } {
  const unknown = new Set<string>();
  const steps = seq.steps.slice(0, SEQUENCE_LIMITS.steps).map((st, i) => {
    const subject = convertFields(st.subject);
    const body = convertFields(st.body);
    for (const u of [...subject.unknown, ...body.unknown]) unknown.add(u);
    return {
      kind: "email" as const,
      // The first step goes on Day 1; a later wait over Growth's 30 days is 30.
      after_days: i === 0 ? 0 : Math.min(st.delayBusinessDays, SEQUENCE_LIMITS.afterDays),
      thread: i === 0 ? ("new" as const) : ("same" as const),
      subject: i === 0 ? subject.text.slice(0, SEQUENCE_LIMITS.subject) || seq.name.slice(0, SEQUENCE_LIMITS.subject) : null,
      body: body.text.slice(0, SEQUENCE_LIMITS.body) || " ",
    };
  });
  const read = readDefinition({ version: 1, mailbox_ids: mailboxIds, window: null, tracking: { opens: false, clicks: false }, steps });
  if ("error" in read) throw new Error(`Fennec's sequence ${seq.slug} does not read as a draft: ${read.error}`);
  return { definition: read.definition, unknown: [...unknown] };
}

export interface HandoverView {
  /** Or why it could not be read. */
  fennec: Asked<GrowthSequencesResponse>;
  made: Array<Pick<SequenceRow, "id" | "name" | "state" | "fennecSequenceId">>;
  running: boolean;
}

export async function readHandover(db: Db, by: User): Promise<HandoverView> {
  const [fennec, made, [job]] = await Promise.all([
    askFennec(sequencesRead, { actorEmail: by.email }),
    db.select({ id: sequences.id, name: sequences.name, state: sequences.state, fennecSequenceId: sequences.fennecSequenceId }).from(sequences).where(isNotNull(sequences.fennecSequenceId)).orderBy(asc(sequences.createdAt), asc(sequences.name), asc(sequences.id)),
    db.select({ id: jobOutbox.id }).from(jobOutbox).where(and(eq(jobOutbox.kind, "outbound.handover"), inArray(jobOutbox.status, ["pending", "running"]))).limit(1),
  ]);
  return { fennec, made, running: Boolean(job) };
}

/** Nothing is sent by it, so it is not held; it cannot be undone. */
export async function startHandover(db: Db, by: User, via: "screen" | "tool"): Promise<Refused | { queued: true }> {
  if (by.kind === "agent" || !canManage(by)) return { error: HANDOVER_COPY.manage };
  const view = await readHandover(db, by);
  if (!view.fennec.ok) return { error: view.fennec.why === "off" ? HANDOVER_COPY.notLinked : TROUBLE_COPY[view.fennec.why] };
  if (view.running) return { error: HANDOVER_COPY.running };
  if (view.fennec.data.handedAt && view.made.length) return { error: HANDOVER_COPY.already };
  if (!view.fennec.data.handedAt && !view.fennec.data.sequences.length) return { error: HANDOVER_COPY.none };
  return db.transaction(async (tx) => {
    await enqueueJob(tx, "outbound.handover", { userId: by.id }, { idempotencyKey: `outbound.handover:${by.id}:${Date.now()}` });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.handover_started", targetType: "fennec_sequences", targetId: "fennec", meta: { via } });
    return { queued: true as const };
  });
}

export async function runHandover(db: Db, payload: { userId?: unknown }, now: Date = new Date()): Promise<{ made: number; people: number; notInMirror: number }> {
  const [by] = await db.select().from(users).where(eq(users.id, String(payload.userId ?? ""))).limit(1);
  if (!by) return { made: 0, people: 0, notInMirror: 0 };
  const asked = await askFennec(sequencesHandOver, { actorEmail: by.email }, 60_000);
  if (!asked.ok) throw new Error(`Fennec's hand-over: ${asked.why}`);
  if (!asked.data.ok) throw new Error(`Fennec refused the hand-over: ${asked.data.words}`);
  const mailboxes = await defaultMailboxes(db, by);
  let made = 0;
  let people = 0;
  let notInMirror = 0;
  for (const seq of asked.data.sequences) {
    // It sent nothing in Fennec, and has nothing to send here.
    if (!seq.steps.length) continue;
    const done = await db.transaction(async (tx) => {
      // Once per Fennec sequence, however often the job runs (`sequences_fennec_key`).
      const [had] = await tx.select({ id: sequences.id }).from(sequences).where(eq(sequences.fennecSequenceId, seq.id)).limit(1);
      if (had) return null;
      const { definition, unknown } = draftFromFennec(seq, mailboxes);
      const row = await insertSequence(tx, by, { name: HANDOVER_COPY.draftName(seq.name), description: HANDOVER_COPY.draftDescription(seq.slug, unknown), timeZone: "UTC", definition }, now);
      await tx.update(sequences).set({ fennecSequenceId: seq.id }).where(eq(sequences.id, row.id));
      const [version] = await tx.execute(sql`SELECT id FROM sequence_versions WHERE sequence_id = ${row.id}`) as unknown as Array<{ id: string }>;
      let arrived = 0;
      let missing = 0;
      for (const e of seq.enrolments) {
        const stepId = definition.steps[Math.min(e.currentStep, definition.steps.length - 1)]?.id ?? null;
        const ok = await waitForStart(tx, by, { sequenceId: row.id, versionId: version!.id }, { fennecContactId: e.contactId, fennecKey: e.id, stepId, nextAt: e.nextRunAt ? new Date(e.nextRunAt) : null }, now);
        if (ok) arrived++;
        else missing++;
      }
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.handover_done", targetType: "sequence", targetId: row.id, meta: { people: arrived, notInMirror: missing } });
      return { arrived, missing };
    });
    if (!done) continue;
    made++;
    people += done.arrived;
    notInMirror += done.missing;
  }
  return { made, people, notInMirror };
}

/**
 * Their rule and address are read at the Start; until then the row carries the default rule and no address. False
 * when Growth's mirror does not hold them, or they wait in this sequence already.
 */
async function waitForStart(tx: Tx, by: User, s: { sequenceId: string; versionId: string }, p: { fennecContactId: string; fennecKey: string; stepId: string | null; nextAt: Date | null }, now: Date): Promise<boolean> {
  const [contact] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.fennecContactId, p.fennecContactId)).limit(1);
  if (!contact) return false;
  const everywhere = await ruleFor(tx, "*");
  const inserted = await tx
    .insert(enrolments)
    .values({
      id: newId("enr"),
      sequenceId: s.sequenceId,
      versionId: s.versionId,
      contactId: contact.id,
      state: "waiting",
      heldBy: "handover",
      basis: "cold",
      region: "*",
      ruleVersionId: everywhere.versionId,
      addressKind: "named",
      subscriber: "unknown",
      stepId: p.stepId,
      nextAt: p.nextAt,
      enteredBy: by.id,
      enteredVia: "handover",
      fennecEnrolmentId: p.fennecKey,
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: enrolments.id });
  return inserted.length > 0;
}

/**
 * The sequence was writing to them already, so neither a deal nor having no reason to write leaves anyone out; the
 * do-not-mail list, their no, blocked companies, the address and the rule still do.
 */
export async function letHandoverIn(tx: Tx, by: User, sequence: SequenceRow, live: SequenceVersionRow, now: Date): Promise<{ entered: number; later: number; leftOut: number }> {
  const waiting = await tx
    .select()
    .from(enrolments)
    .where(and(eq(enrolments.sequenceId, sequence.id), eq(enrolments.state, "waiting"), eq(enrolments.heldBy, "handover")))
    .orderBy(asc(enrolments.createdAt), asc(enrolments.id));
  if (!waiting.length) return { entered: 0, later: 0, leftOut: 0 };
  const ids = waiting.map((w) => w.contactId!).filter(Boolean);
  const [contactRows, prospectRows] = await Promise.all([
    tx.select().from(contacts).where(inArray(contacts.id, ids)),
    tx.select().from(prospects).where(inArray(prospects.contactId, ids)),
  ]);
  const contactOf = new Map(contactRows.map((c) => [c.id, c]));
  const prospectOf = new Map(prospectRows.map((p) => [p.contactId!, p]));
  const present = waiting.filter((w) => w.contactId && contactOf.has(w.contactId));
  const people: AdmitPerson[] = present.map((w) => ({ contact: contactOf.get(w.contactId!)! as never, prospect: prospectOf.get(w.contactId!) ?? null, reasonWords: null, lines: {} }));
  const answers = await admitBatch(tx, live.definition, people, { now, handedOver: true });
  let room = sequence.dailyNew - (await startedToday(tx, sequence.id, now));
  let entered = 0;
  let later = 0;
  let leftOut = 0;
  const stepIds = new Set(live.definition.steps.map((st) => st.id));
  for (const [i, w] of present.entries()) {
    const a = answers[i]!;
    if (a.answer === "out") {
      await tx.update(enrolments).set({ state: "stopped", heldBy: null, stopReason: "left_out", stopWords: a.words.slice(0, 500), stoppedAt: now, stoppedVia: "system" }).where(eq(enrolments.id, w.id));
      leftOut++;
      continue;
    }
    const frozen = { ...a.frozen, decision: a.askOnce ? ("ask_once" as const) : ("allowed" as const) };
    const seen: EnrolmentSeen = { contactId: w.contactId!, address: a.address, mailboxId: a.mailboxId, versionPrint: live.fingerprint, decision: frozen.decision, basis: a.basis, frozen: a.frozen };
    const print = enrolmentPrint(seen);
    const goes = room > 0;
    if (goes) room--;
    await tx
      .update(enrolments)
      .set({
        versionId: live.id,
        mailboxId: a.mailboxId,
        basis: a.basis,
        region: a.region,
        ruleVersionId: a.ruleVersionId,
        addressKind: a.addressKind,
        subscriber: a.subscriber,
        address: a.address,
        frozen,
        print,
        stepId: w.stepId && stepIds.has(w.stepId) ? w.stepId : live.definition.steps[0]!.id,
        state: goes ? "active" : "waiting",
        heldBy: goes ? null : "daily_limit",
        // Kept; a date already past goes as soon as started.
        nextAt: goes ? (w.nextAt && w.nextAt > now ? w.nextAt : now) : w.nextAt,
        ...(goes ? { releasedBy: by.id, releasedAt: now, releasedPrint: print } : {}),
      })
      .where(eq(enrolments.id, w.id));
    if (goes) {
      await enrolmentsStarted(tx, [w.id], now);
      entered++;
    } else later++;
  }
  // The mirror no longer holds them (erased since): nobody to write to.
  for (const w of waiting.filter((x) => !present.includes(x))) {
    await tx.update(enrolments).set({ state: "stopped", heldBy: null, stopReason: "fennec_gone", stoppedAt: now, stoppedVia: "system" }).where(eq(enrolments.id, w.id));
    leftOut++;
  }
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.people_released", targetType: "sequence", targetId: sequence.id, meta: { released: entered, waiting: later, leftOut, via: "handover" } });
  return { entered, later, leftOut };
}

/** Fennec's outbox retries meanwhile. */
export const ENROL_PATIENCE_MS = 24 * 3_600_000;

/** Once per enrol key. */
async function nudgeMirror(db: Db, key: string): Promise<void> {
  await enqueueJob(db, "fennec.mirror", { once: true }, { idempotencyKey: `fennec.mirror:enrol:${key}` });
}

/** Its owner, else whoever made it. */
async function actingFor(dbx: DbOrTx, sequence: SequenceRow): Promise<User | null> {
  const id = sequence.ownerId ?? sequence.createdBy;
  if (!id) return null;
  const [u] = await dbx.select().from(users).where(eq(users.id, id)).limit(1);
  return u ?? null;
}

/** Once per Fennec key: a repeat answers `replay`. A sequence not started yet keeps them waiting for its Start. */
export async function enterFromFennec(db: Db, body: FennecEnrolRequest, now: Date = new Date()): Promise<{ accepted: true; replay: boolean } | { notYet: true }> {
  const [seen] = await db.select({ id: enrolments.id }).from(enrolments).where(eq(enrolments.fennecEnrolmentId, body.key)).limit(1);
  if (seen) return { accepted: true, replay: true };
  const [sequence] = await db.select().from(sequences).where(eq(sequences.fennecSequenceId, body.sequenceId)).limit(1);
  const [contact] = await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.fennecContactId, body.contactId)).limit(1);
  if (sequence?.state === "archived") return { accepted: true, replay: false };
  // Someone the mirror has not read yet, or a hand-over whose draft is still being made: not yet, so Fennec's outbox
  // tries again. A day on, the enrol is let go and the managers hear once.
  if (!sequence || !contact) {
    if (now.getTime() - new Date(body.at).getTime() < ENROL_PATIENCE_MS) {
      await nudgeMirror(db, body.key);
      return { notYet: true };
    }
    await tellManagers(db, { topic: "trouble", tone: "warning", title: HANDOVER_COPY.enrolLostTitle, body: HANDOVER_COPY.enrolLost, href: "/settings/connections#fennec", groupKey: `fennec-enrol-lost:${now.toISOString().slice(0, 10)}` });
    return { accepted: true, replay: false };
  }
  const by = await actingFor(db, sequence);
  if (!by) return { accepted: true, replay: false };
  if (sequence.state === "draft") {
    const [draft] = (await db.execute(sql`SELECT id, definition FROM sequence_versions WHERE sequence_id = ${sequence.id} AND state IN ('draft', 'waiting') LIMIT 1`)) as unknown as Array<{ id: string; definition: SequenceDefinition }>;
    if (draft) await db.transaction((tx) => waitForStart(tx, by, { sequenceId: sequence.id, versionId: draft.id }, { fennecContactId: body.contactId, fennecKey: body.key, stepId: draft.definition.steps[0]?.id ?? null, nextAt: null }, now));
    return { accepted: true, replay: false };
  }
  await addToSequence(db, by, sequence.id, [{ contactId: contact.id }], "rule", { now, fennecKey: body.key });
  return { accepted: true, replay: false };
}

/**
 * They never saw the message as it would go, so it is a tool's ask: while the hold is on it waits for a person. Once
 * per key.
 */
export async function addFromFennec(db: Db, body: FennecSequenceAddRequest, opts: { now?: Date; mx?: (address: string) => boolean | undefined } = {}): Promise<FennecSequenceAddResponse> {
  const refuse = (reason: string, words: string) => ({ ok: false as const, reason, words: words.slice(0, 500) });
  const by = await fennecActor(db, body.actorEmail);
  if (!by) return refuse("not_a_user", PERSON_WORDS.notAUser);
  // An enrolment needs a picture of them under a minute old: read now, as a send does. Someone Fennec made within that
  // minute is read for once more.
  const read = await readBeforeSend(db);
  if (!read.go) return refuse("fennec_behind", PERSON_WORDS.behind);
  let contact = await contactFromFennec(db, body.contactId);
  if (!contact) {
    await readFennec(db, { maxPages: 20, budgetMs: 10_000 });
    contact = await contactFromFennec(db, body.contactId);
  }
  if (!contact) return refuse("not_here_yet", PERSON_WORDS.notHere);
  const key = `person:${body.key}`;
  const standing = async (): Promise<FennecSequenceAddResponse | null> => {
    const [e] = await db.select({ state: enrolments.state, heldBy: enrolments.heldBy }).from(enrolments).where(and(eq(enrolments.fennecEnrolmentId, key), eq(enrolments.contactId, contact.id))).limit(1);
    if (!e) return null;
    const url = growthUrl(`/outreach/${body.sequenceId}`);
    if (e.state !== "waiting") return { ok: true, outcome: "entered", words: PERSON_WORDS.entered, url };
    return { ok: true, outcome: "waiting", words: !e.heldBy || e.heldBy === "ask" ? PERSON_WORDS.held : PERSON_WORDS.later(HELD_WORDS[e.heldBy] ?? e.heldBy), url };
  };
  const before = await standing();
  if (before) return before;
  const [sequence] = await db.select({ state: sequences.state }).from(sequences).where(eq(sequences.id, body.sequenceId)).limit(1);
  if (sequence?.state !== "live") return refuse("not_open", PERSON_WORDS.notOpen);
  try {
    const done = await addToSequence(db, by, body.sequenceId, [{ contactId: contact.id }], "tool", { ...opts, reasonWords: body.reason ?? undefined, fennecKey: key });
    if ("error" in done) return refuse("refused", done.error);
    if (!done.entered && !done.waiting) return refuse("left_out", done.preview.people[0]?.words ?? PERSON_WORDS.notOpen);
  } catch (err) {
    // Two presses at once: one live enrolment each (`enrolments_one_live_per_sequence`), and the first one stands.
    if (!isUniqueViolation(err)) throw err;
  }
  return (await standing()) ?? refuse("left_out", PERSON_WORDS.notOpen);
}

/** Every live enrolment of theirs. Never held, and twice changes nothing. */
export async function stopFromFennec(db: Db, body: FennecStopRequest, now: Date = new Date()): Promise<{ accepted: true; replay: boolean }> {
  const fennecIds = new Set<string>();
  if (body.contactId) fennecIds.add(body.contactId);
  if (body.dealId) {
    const [deal] = await db.select({ people: fennecDeals.contactFennecIds }).from(fennecDeals).where(eq(fennecDeals.id, body.dealId)).limit(1);
    for (const id of deal?.people ?? []) fennecIds.add(id);
  }
  if (!fennecIds.size) return { accepted: true, replay: true };
  const people = await db.select({ id: contacts.id }).from(contacts).where(inArray(contacts.fennecContactId, [...fennecIds]));
  // Anyone of Fennec's may: stopping only ever means less is sent.
  const actor = body.actorEmail ? await fennecActor(db, body.actorEmail) : null;
  const reason = body.actorEmail ? ("person" as const) : ("rule" as const);
  let stopped = 0;
  await db.transaction(async (tx) => {
    for (const p of people) {
      const done = await stopFor(tx, { contactId: p.id }, reason, actor ? { userId: actor.id, via: "screen" } : { userId: null, via: "system" }, { at: now });
      stopped += done.stopped.length;
      if (body.actorEmail) for (const e of done.stopped) await writeAudit(tx, { actor: actor ? { type: "user", id: actor.id } : { type: "system" }, action: "outreach.enrolment_stopped", targetType: "enrolment", targetId: e.id, meta: { via: "fennec" } });
    }
  });
  return { accepted: true, replay: stopped === 0 };
}
