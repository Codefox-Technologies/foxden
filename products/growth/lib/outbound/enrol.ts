import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { liveSuppressions } from "@/lib/audience/suppressions";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { companyAddress } from "@/lib/company/address";
import type { Db, DbOrTx } from "@/lib/db/client";
import { contacts as contactsTable, enrolments, instanceSettings, outreachMailboxes, prospects, prospectReasons, sequenceVersions, sequences as sequencesTable, users, type EnrolmentRow, type SequenceRow, type SequenceVersionRow } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { settleAsks } from "@/lib/notifications/service";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { mxFromCache } from "./address-check";
import { admitBatch, footFor, type Admitted, type AdmitOutWhy, type AdmitPerson } from "./admit";
import { memberBookingLink, withBookingRef } from "./arctic";
import { isPracticeArcticUrl, practiceArcticDir } from "./practice-arctic";
import { markConnected } from "./engine/advance";
import { stopFor } from "./engine/stop";
import { ruleFor } from "./rules/store";
import { mergeFieldsIn, SEQUENCE_LIMITS, stepDays, type SequenceDefinition, type SequenceStep } from "./definition";
import { askPrint, enrolmentPrint, type EnrolmentSeen } from "./fingerprint";
import { sequenceWithVersions } from "./sequences";
import { fillFields, type MergeValues } from "./merge";
import { versionText } from "./variants";
import type { VariantKey } from "./definition";
import { ADMIT_WORDS, ASK_COPY, ENROL_WORDS } from "./words";
import { askText } from "./ask";
import { enrolmentsStarted } from "./events";
import { stepLine } from "./summary";

/**
 * Adding people to a sequence, and what their release is bound to (DESIGN 6.5, 9.2). The same functions serve the
 * screens and the tools: `previewEnrolment` answers what `admit` would do, each person's first message as it would go
 * and the prints; `addToSequence` enters them (on screen, at once against the batch print; through a tool while the
 * hold is on, waiting for a person; from a rule, a journey or the handover, within the day's `daily_new` or held at
 * its limit). Stopping, pausing, removing and recording an outcome are anyone's and never held (`stopFor` in
 * `engine/stop.ts` is the one way an enrolment ends; these are the doors a person or a tool uses beside it).
 */

export type EnteredVia = "screen" | "tool" | "rule" | "journey" | "handover";

// ---- the booking link, frozen at release (A8, DESIGN 13.3) -------------------------------------------------------

/** Whether a version's words name `{{booking_link}}` anywhere (a step, a variant, a subject). */
export function usesBookingLink(def: SequenceDefinition): boolean {
  return mergeFieldsIn(JSON.stringify(def.steps)).some((f) => f.field === "booking_link");
}

/**
 * Each mailbox's owner's default booking link in Arctic, asked before a release's transaction (Arctic is never asked
 * inside one), once per owner however many people go: Arctic's ask, its reference added per enrolment by
 * `withBookingLink`. A mailbox whose owner has none, or Arctic off or unreachable, maps to null: the field's fallback.
 */
export async function bookingLinks(dbx: DbOrTx, mailboxIds: ReadonlyArray<string | null>): Promise<Map<string, string | null>> {
  const ids = [...new Set(mailboxIds.filter((m): m is string => !!m))];
  const out = new Map<string, string | null>();
  if (!ids.length) return out;
  const owners = await dbx.select({ id: outreachMailboxes.id, email: users.email }).from(outreachMailboxes).innerJoin(users, eq(users.id, outreachMailboxes.ownerId)).where(inArray(outreachMailboxes.id, ids));
  const asked = new Map<string, string | null>();
  for (const o of owners) {
    if (!asked.has(o.email)) {
      const answer = await memberBookingLink(o.email);
      asked.set(o.email, answer.ok ? answer.url : null);
    }
    out.set(o.id, asked.get(o.email) ?? null);
  }
  return out;
}

/**
 * A released person's frozen parts with their booking link: the owner's link with this enrolment's reference, or null.
 *
 * The booking link is written after the print check and is not part of any enrolment print, by decision (review L4):
 * whether a message carries `{{booking_link}}` is in the version print, and whose link it is follows from the mailbox,
 * which is in the enrolment print; the address itself is the mailbox owner's own scheduling page in Arctic with this
 * enrolment's reference, words nobody (no tool, no person) writes per person. Putting it in the print would mean asking
 * Arctic on every draw of a panel and inside the release's comparison, so a slow Arctic would hold every release; and a
 * person changing their own Arctic page between a draw and a release changes no word anyone read.
 */
function withBookingLink(frozen: EnrolmentRow["frozen"], links: Map<string, string | null> | null, mailboxId: string | null, enrolmentId: string): EnrolmentRow["frozen"] {
  if (!links) return frozen;
  const url = mailboxId ? (links.get(mailboxId) ?? null) : null;
  return { ...frozen, booking_link: url ? withBookingRef(url, enrolmentId) : null };
}

/** Freezes the booking link of people just let in by the engine (the day's room, `engine/tick.ts`), before any step of theirs is made. */
export async function freezeBookingLinks(db: Db, enrolmentIds: readonly string[]): Promise<void> {
  if (!enrolmentIds.length) return;
  const rows = await db
    .select({ id: enrolments.id, mailboxId: enrolments.mailboxId, frozen: enrolments.frozen, definition: sequenceVersions.definition })
    .from(enrolments)
    .innerJoin(sequenceVersions, eq(sequenceVersions.id, enrolments.versionId))
    .where(inArray(enrolments.id, [...enrolmentIds]));
  const need = rows.filter((r) => usesBookingLink(r.definition));
  if (!need.length) return;
  const links = await bookingLinks(db, need.map((r) => r.mailboxId));
  for (const r of need) await db.update(enrolments).set({ frozen: withBookingLink(r.frozen, links, r.mailboxId, r.id) }).where(eq(enrolments.id, r.id));
}

// ---- the first message, as a person would get it ---------------------------------------------------------------

/** The merge values one person's first email reads. */
export function valuesFor(contact: { firstName: string | null; lastName: string | null; company: string | null }, fennecTitle: string | null, frozen: { reason?: string | null; lines?: Record<string, string>; sender_name?: string; booking_link?: string | null }, stepId: string): MergeValues {
  const sender = frozen.sender_name ?? "";
  return {
    first_name: contact.firstName,
    last_name: contact.lastName,
    company: contact.company,
    title: fennecTitle,
    reason: frozen.reason ?? null,
    line: frozen.lines?.[stepId] ?? null,
    sender_first_name: sender.split(" ")[0] ?? null,
    sender_name: sender || null,
    // A link the practice Arctic made goes in no email once the practice is off: the field's fallback stands instead.
    booking_link: isPracticeArcticUrl(frozen.booking_link) && !practiceArcticDir() ? null : (frozen.booking_link ?? null),
    source_line: null,
  };
}

/** The first email step a person would get, filled for them, with the foot: as the panel and the ask draw it. */
export function firstEmailOf(def: SequenceDefinition, frozen: { variants?: Record<string, VariantKey>; signature?: string; foot?: { lines: string[] } }, values: MergeValues): { stepId: string; subject: string | null; text: string; missing: string[] } | null {
  const step = def.steps.find((s): s is Extract<SequenceStep, { kind: "email" }> => s.kind === "email");
  if (!step) return null;
  const { subject, body } = versionText(step, frozen.variants?.[step.id] ?? "a");
  const filled = fillFields(body, values);
  const head = subject === null ? null : fillFields(subject, values);
  const text = [filled.text.trim(), frozen.signature?.trim(), ...(frozen.foot?.lines ?? [])].filter(Boolean).join("\n\n");
  return { stepId: step.id, subject: head ? head.text : null, text, missing: [...new Set([...filled.missing, ...(head?.missing ?? [])])] };
}

// ---- the preview ------------------------------------------------------------------------------------------------

export interface PreviewPersonAnswer {
  contactId: string;
  name: string;
  /** What admission says: in, or out with its sentence. */
  in: boolean;
  words: string | null;
  /** Out: why, as a word a count groups by (a journey's step keeps it); null for someone in. */
  why: AdmitOutWhy | null;
  /** For someone in: their first message as it would go. */
  first: { subject: string | null; text: string; missing: string[] } | null;
  /** The rest of their road, one line each. */
  then: string[];
  print: string | null;
  basis: string | null;
  region: string | null;
  /** For someone in although Fennec has them as a customer or in an open deal: the sentence that says so; else null. */
  inDeal: string | null;
}

export interface PreviewAnswer {
  people: PreviewPersonAnswer[];
  /** The batch print of everyone in, as drawn. */
  batchPrint: string;
}

/** What one preview drew for everyone: the answer the screens and tools read, with each admitted person's frozen parts. */
interface Previewled {
  preview: PreviewAnswer;
  admitted: Map<string, Admitted>;
  live: SequenceVersionRow;
}

/**
 * The unexpired reason words for each prospect, newest first, keyed by prospect id. A score reason ("Reached
 * Sales-ready ... (72 points: ...)") is a reason for a person to write, never a merge value: it is left out, so no add
 * that nobody reads (a Fennec rule's) mails it as `{{reason}}` (review L6).
 */
async function newestReasons(dbx: DbOrTx, prospectIds: string[]): Promise<Map<string, string>> {
  if (!prospectIds.length) return new Map();
  const rows = await dbx
    .select({ prospectId: prospectReasons.prospectId, words: prospectReasons.words })
    .from(prospectReasons)
    .where(and(inArray(prospectReasons.prospectId, prospectIds), sql`${prospectReasons.expiresAt} > now()`, sql`${prospectReasons.kind} <> 'score'`))
    .orderBy(desc(prospectReasons.seenAt));
  const out = new Map<string, string>();
  for (const r of rows) if (r.prospectId && !out.has(r.prospectId)) out.set(r.prospectId, r.words);
  return out;
}

/** The people asked about, in the order they were asked (a plain read returns the table's order, which updates move). */
async function previewContacts(dbx: DbOrTx, ids: string[]) {
  if (!ids.length) return [] as never[];
  const at = new Map(ids.map((id, i) => [id, i]));
  return (await dbx.select().from(contactsTable).where(inArray(contactsTable.id, ids))).sort((a, b) => at.get(a.id)! - at.get(b.id)!);
}

type PreviewOpts = { now?: Date; mx?: (address: string) => boolean | undefined; lines?: Record<string, Record<string, string>>; reasons?: Record<string, string>; postalAddress?: string | null; evenInDeal?: readonly string[] | "everyone" };

async function previewled(dbx: DbOrTx, s: { sequence: SequenceRow; live: SequenceVersionRow }, contactIds: string[], opts: PreviewOpts = {}): Promise<Previewled> {
  const now = opts.now ?? new Date();
  const def = s.live.definition;
  const loaded = await previewContacts(dbx, contactIds);
  const prospectRows = loaded.length ? await dbx.select().from(prospects).where(inArray(prospects.contactId, loaded.map((c) => c.id))) : [];
  const byContact = new Map(prospectRows.map((p) => [p.contactId!, p]));
  const reasons = await newestReasons(dbx, prospectRows.map((p) => p.id));
  const people: AdmitPerson[] = loaded.map((contact) => ({
    contact: contact as never,
    prospect: byContact.get(contact.id) ?? null,
    reasonWords: opts.reasons?.[contact.id] ?? (byContact.has(contact.id) ? reasons.get(byContact.get(contact.id)!.id) ?? null : null),
    lines: opts.lines?.[contact.id] ?? {},
  }));
  const answers = await admitBatch(dbx, def, people, { now, mx: opts.mx, postalAddress: opts.postalAddress, evenInDeal: opts.evenInDeal, sequenceId: s.sequence.id });
  const days = stepDays(def);
  const firstEmailStep = def.steps.find((st): st is Extract<SequenceStep, { kind: "email" }> => st.kind === "email");
  const out: PreviewPersonAnswer[] = [];
  const pairs: Array<{ id: string; print: string }> = [];
  const admitted = new Map<string, Admitted>();
  for (const [i, contact] of loaded.entries()) {
    const answer = answers[i]!;
    const name = contact.firstName || contact.email.split("@")[0] || "This person";
    if (answer.answer === "out") {
      out.push({ contactId: contact.id, name, in: false, words: answer.words, why: answer.why, first: null, then: [], print: null, basis: null, region: null, inDeal: null });
      continue;
    }
    const values = valuesFor({ firstName: contact.firstName, lastName: contact.lastName, company: contact.company }, (contact.fennecRecord as { jobTitle: string | null } | null)?.jobTitle ?? null, answer.frozen, firstEmailStep?.id ?? "");
    const email = firstEmailOf(def, answer.frozen, values);
    // A rule that asks first: the first email goes as the one ask (B4), so the panel draws the ask, with the foot.
    const askWords = answer.askOnce ? answer.rule.must_carry.consent_ask : null;
    const first =
      email && askWords
        ? { subject: email.subject, text: [askText(askWords, ASK_COPY.linkShown), answer.frozen.signature?.trim(), ...(answer.frozen.foot?.lines ?? [])].filter(Boolean).join("\n\n"), missing: [] }
        : email;
    const then = def.steps.slice(1).map((step, j) => stepLine(step, days[j + 1]!));
    const seen: EnrolmentSeen = { contactId: contact.id, address: answer.address, mailboxId: answer.mailboxId, versionPrint: s.live.fingerprint, decision: answer.askOnce ? "ask_once" : "allowed", basis: answer.basis, frozen: answer.frozen };
    const print = enrolmentPrint(seen);
    out.push({ contactId: contact.id, name, in: true, words: null, why: null, first, then, print, basis: answer.basis, region: answer.region, inDeal: answer.inDeal });
    admitted.set(contact.id, answer);
    pairs.push({ id: contact.id, print });
  }
  return { preview: { people: out, batchPrint: askPrint(pairs) }, admitted, live: s.live };
}

/**
 * What adding each person would do (DESIGN 6.5): who can be reached and by which rule, who is left out and why, each
 * admitted person's first message as it would go with the foot, the rest as one line each, and the prints. Changes
 * nothing.
 */
export async function previewEnrolment(dbx: DbOrTx, sequenceId: string, contactIds: string[], opts: PreviewOpts = {}): Promise<PreviewAnswer | Refused> {
  const s = await sequenceWithVersions(dbx, sequenceId);
  if (!s || !s.live) return { error: ENROL_WORDS.notLive };
  return (await previewled(dbx, { sequence: s.sequence, live: s.live }, contactIds, opts)).preview;
}

// ---- adding -----------------------------------------------------------------------------------------------------

export interface AddPerson {
  contactId: string;
  reasonId?: string;
  lines?: Record<string, string>;
  /** Write to them although Fennec has them as a customer or in an open deal: a person's choice on screen, for this add only. */
  evenInDeal?: boolean;
}

/** Who a person chose to write to although they are in a deal, for the activity entry: how many, and their ids. */
const inDealMeta = (contactIds: readonly string[]): { evenInDeal?: number; evenInDealIds?: string } => (contactIds.length ? { evenInDeal: contactIds.length, evenInDealIds: contactIds.join(",") } : {});

/** Whether any submitted lines carry words (the screen's own last input, never a staleness of its own add). */
function hasLines(lines: Record<string, Record<string, string>>): boolean {
  return Object.values(lines).some((one) => Object.values(one).some((line) => line.trim() !== ""));
}

/** How many people's first steps have started today (their release was today, UTC): the day's `daily_new` room. */
export async function startedToday(dbx: DbOrTx, sequenceId: string, now: Date): Promise<number> {
  const [row] = (await dbx.execute(sql`SELECT count(*)::int AS n FROM enrolments WHERE sequence_id = ${sequenceId} AND released_at >= date_trunc('day', ${now.toISOString()}::timestamptz, 'UTC')`)) as unknown as Array<{ n: number }>;
  return row?.n ?? 0;
}

export interface AddOutcome {
  /** What the preview answered for everyone named (the panel the ask draws). */
  preview: PreviewAnswer;
  entered: number;
  /** People who wait (held): the ask, the day's limit, or the handover. */
  waiting: number;
  leftOut: number;
  sequence: SequenceRow;
}

/**
 * Add people to a live sequence (DESIGN 6.5, 9.5). On screen (`via: "screen"`), a member who can use Growth enters
 * them at once against the batch print of what the panel drew; a change since that would alter what goes is refused
 * stale. Through a tool while the hold is on they wait (`held_by: 'ask'`). From a rule or a journey they enter while
 * `rule_entries` is on and the day has room, else they wait at `daily_limit`; the handover's people wait for the
 * sequence's Start. A customer, or someone in an open deal in Fennec, is left out unless the person adding them on
 * screen chose them (`evenInDeal`, kept in the activity); a journey's step takes them; an ask
 * waits with the sentence, and only a release that names them lets them in. Whoever enters is in: their first step is
 * due now (the engine sends it in its window).
 */
export async function addToSequence(db: DbOrTx, by: User, sequenceId: string, people: AddPerson[], via: EnteredVia, input: { batchPrint?: unknown; now?: Date; mx?: (address: string) => boolean | undefined; postalAddress?: string | null; note?: string | null; fennecKey?: string; reasonWords?: string } = {}): Promise<Refused | AddOutcome> {
  const now = input.now ?? new Date();
  if (typeof input.note === "string" && input.note.length > 500) return { error: ENROL_WORDS.noteLong };
  const s = await sequenceWithVersions(db, sequenceId);
  if (!s || !s.live) return { error: ENROL_WORDS.notLive };
  if (s.sequence.state === "archived") return { error: ENROL_WORDS.archived };
  if (!people.length) return { error: ENROL_WORDS.noPeople };
  const chosen = people.filter((p) => p.evenInDeal === true).map((p) => p.contactId);
  if (chosen.length && (via !== "screen" || by.kind === "agent")) return { error: ENROL_WORDS.evenInDeal };
  const ids = [...new Set(people.map((p) => p.contactId))];
  if (ids.length !== people.length) return { error: ENROL_WORDS.noPeople };

  const reasonRows = [...new Set(people.map((p) => p.reasonId).filter((v): v is string => v !== undefined))];
  const reasonWords = new Map<string, string>();
  if (reasonRows.length) for (const r of await db.select({ id: prospectReasons.id, words: prospectReasons.words }).from(prospectReasons).where(inArray(prospectReasons.id, reasonRows))) reasonWords.set(r.id, r.words);
  const reasons: Record<string, string> = {};
  for (const p of people) if (p.reasonId && reasonWords.has(p.reasonId)) reasons[p.contactId] = reasonWords.get(p.reasonId)!;
  // A journey's reason line (its step's words, else its trigger's), for whoever has no reason of their own.
  if (input.reasonWords) for (const p of people) reasons[p.contactId] ??= input.reasonWords.slice(0, 500);
  const lines: Record<string, Record<string, string>> = {};
  for (const p of people) lines[p.contactId] = p.lines ?? {};

  const hold = via === "tool" ? await mustAsk(db, by, "tool") : false;
  const evenInDeal = hold || via === "journey" ? "everyone" : chosen;
  const drawn = await previewled(db, { sequence: s.sequence, live: s.live }, ids, { now, mx: input.mx, lines, reasons, postalAddress: input.postalAddress, evenInDeal });
  const known = new Set(drawn.preview.people.map((p) => p.contactId));
  for (const id of ids) if (!known.has(id)) return { error: ADMIT_WORDS.notFound("One of the people named") };

  let entering = 0;
  // Whoever enters now is released now: their booking link is asked of Arctic first, outside the transaction. A
  // journey's add runs inside the person's move, where Arctic is never asked: the engine freezes theirs before their
  // first step is made (`engine/tick.ts`).
  const links = !hold && via !== "handover" && via !== "journey" && usesBookingLink(drawn.live.definition) ? await bookingLinks(db, [...drawn.admitted.values()].map((a) => a.mailboxId)) : null;

  return db.transaction(async (tx) => {
    // The day's room, counted under the sequence's lock (as a release counts it), so two adds at once cannot both
    // start the last places.
    const [locked] = await tx.select({ dailyNew: sequencesTable.dailyNew }).from(sequencesTable).where(eq(sequencesTable.id, sequenceId)).for("update").limit(1);
    const room = (locked?.dailyNew ?? s.sequence.dailyNew) - (await startedToday(tx, sequenceId, now));
    const rows: Array<typeof enrolments.$inferInsert> = [];
    let waiting = 0;
    let leftOut = 0;
    let entered = 0;
    if (via === "screen") {
      const given = typeof input.batchPrint === "string" && input.batchPrint ? input.batchPrint : null;
      if (!given) return { error: ENROL_WORDS.batchPrint };
      // The lines the person is typing are their own last words and never stale their own add; everything else that
      // changes what would go (a reason, an address, the rule, the version) does.
      if (hasLines(lines)) {
        const withoutLines = await previewled(tx, { sequence: s.sequence, live: s.live! }, ids, { now, mx: input.mx, reasons, postalAddress: input.postalAddress, evenInDeal });
        if (given !== withoutLines.preview.batchPrint) return { error: ENROL_WORDS.personChanged };
      } else if (given !== drawn.preview.batchPrint) return { error: ENROL_WORDS.personChanged };
    }
    for (const person of drawn.preview.people) {
      if (!person.in) {
        leftOut++;
        continue;
      }
      const admit = drawn.admitted.get(person.contactId)!;
      let state: "waiting" | "active" = "active";
      let heldBy: "ask" | "daily_limit" | "rule_change" | "handover" | "entries_off" | null = null;
      if (hold) {
        state = "waiting";
        heldBy = "ask";
      } else if (via === "handover") {
        state = "waiting";
        heldBy = "handover";
      } else if ((via === "rule" || via === "journey") && !s.sequence!.ruleEntries) {
        // Rules and journeys may not add people now: they wait for a person, never for the engine's next day.
        state = "waiting";
        heldBy = "entries_off";
      } else if (entering >= room) {
        state = "waiting";
        heldBy = "daily_limit";
      }
      const added = people.find((p) => p.contactId === person.contactId)!;
      const enrolmentId = newId("enr");
      const frozen = { ...admit.frozen, decision: admit.askOnce ? ("ask_once" as const) : ("allowed" as const), ...(hold && admit.inDeal ? { in_deal: admit.inDeal } : {}) };
      rows.push({
        id: enrolmentId,
        sequenceId,
        versionId: drawn.live.id,
        contactId: person.contactId,
        mailboxId: admit.mailboxId,
        state,
        heldBy,
        basis: admit.basis,
        region: admit.region,
        ruleVersionId: admit.ruleVersionId,
        addressKind: admit.addressKind,
        subscriber: admit.subscriber,
        address: admit.address,
        reasonId: added.reasonId ?? null,
        frozen: state === "active" ? withBookingLink(frozen, links, admit.mailboxId, enrolmentId) : frozen,
        stepId: drawn.live.definition.steps[0]!.id,
        nextAt: state === "active" ? now : null,
        print: person.print,
        enteredBy: by.id,
        enteredVia: via,
        // A Fennec rule's entry keeps Fennec's once-key, so a repeated delivery enters nobody twice (handover.ts).
        fennecEnrolmentId: input.fennecKey ?? null,
        ...(heldBy === "ask" ? { askedAt: now, askNote: input.note ?? null } : {}),
        ...(state === "active" ? { releasedBy: by.id, releasedAt: now, releasedPrint: person.print } : {}),
        createdAt: now,
      });
      if (state === "active") {
        entered++;
        entering++;
      } else waiting++;
    }
    if (rows.length) await tx.insert(enrolments).values(rows);
    await enrolmentsStarted(tx, rows.filter((r) => r.state === "active").map((r) => r.id!), now);
    await tx.update(sequencesTable).set({ updatedAt: now }).where(eq(sequencesTable.id, sequenceId));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.people_added", targetType: "sequence", targetId: sequenceId, meta: { entered, waiting, leftOut, via, ...inDealMeta(drawn.preview.people.filter((p) => p.inDeal && chosen.includes(p.contactId)).map((p) => p.contactId)) } });
    // A place in the day's limit comes by itself; an ask, or a rule not let in yet, waits for a person. One unread notice a sequence.
    if (rows.some((r) => r.heldBy === "ask" || r.heldBy === "entries_off")) await tellManagers(tx, { topic: "asks", tone: "accent", title: `People wait to enter ${s.sequence!.name}`, body: "Nothing is sent to them until a person lets them in, or sends them back.", href: `/outreach/${sequenceId}#people`, groupKey: `sequence:${sequenceId}:people` });
    return { preview: drawn.preview, entered, waiting, leftOut, sequence: s.sequence! };
  });
}

/**
 * A journey's step adds the person to a sequence (A9, DESIGN 13.6), inside their move: as any add from a journey does
 * (`addToSequence` with `via: "journey"`: the sequence's own admission, its day's limit, and "Rules and journeys" on
 * its Start, the person's release; while that is off they wait for a person). The add acts as whoever released the
 * journey's version. Its outcome is the step run's: `done` (entered), `queued` (waiting for a place or a person), or
 * `skipped` with `no_sequence`, `sequence_paused`, `in_another_sequence`, `left_this_sequence` (they left it by their own
 * act before), why admission left them out (`AdmitOutWhy`: `do_not_mail`, `address_no_mx` and the rest) or
 * `no_publisher`. Runs kept before admission said why read `left_out`.
 */
export async function addFromJourney(
  tx: DbOrTx,
  a: { sequenceId: string; contactId: string; journeyId: string; versionId: string; reason: string; now: Date },
): Promise<{ outcome: "done" | "queued" | "skipped"; detail?: string }> {
  const [seq] = await tx.select({ state: sequencesTable.state }).from(sequencesTable).where(eq(sequencesTable.id, a.sequenceId)).limit(1);
  if (!seq || seq.state === "archived" || seq.state === "draft") return { outcome: "skipped", detail: "no_sequence" };
  if (seq.state === "paused") return { outcome: "skipped", detail: "sequence_paused" };
  // "One sequence at a time", as admission reads it (review L4): while it is on, someone active or paused in another
  // sequence is passed over; while it is off, only the sequence's own admission decides.
  const [elsewhere] = (await tx.execute(sql`
    SELECT 1 FROM enrolments WHERE contact_id = ${a.contactId} AND sequence_id <> ${a.sequenceId} AND state IN ('active', 'paused')
      AND coalesce((SELECT outreach_one_at_a_time FROM instance_settings LIMIT 1), true) LIMIT 1`)) as unknown as unknown[];
  if (elsewhere) return { outcome: "skipped", detail: "in_another_sequence" };
  // Never back into a sequence they left by their own act (a reply, an opt-out, a person's stop, a booking, their
  // company's reply): a journey on "replies to outreach" would otherwise mail them its first email again (review M6).
  const [leftByThem] = (await tx.execute(sql`
    SELECT 1 FROM enrolments WHERE contact_id = ${a.contactId} AND sequence_id = ${a.sequenceId} AND state = 'stopped'
      AND stop_reason IN ('replied', 'opted_out', 'person', 'booked', 'company_replied') LIMIT 1`)) as unknown as unknown[];
  if (leftByThem) return { outcome: "skipped", detail: "left_this_sequence" };
  const [publisher] = (await tx.execute(sql`
    SELECT coalesce(v.approved_by, v.published_by) AS id FROM journey_versions v WHERE v.id = ${a.versionId} LIMIT 1`)) as unknown as Array<{ id: string | null }>;
  const [by] = publisher?.id ? await tx.select().from(users).where(eq(users.id, publisher.id)).limit(1) : [];
  if (!by) return { outcome: "skipped", detail: "no_publisher" };
  // DNS is never waited on inside the move: the address check reads only the day's cache (review L2).
  const done = await addToSequence(tx, by, a.sequenceId, [{ contactId: a.contactId }], "journey", { now: a.now, reasonWords: a.reason, mx: (address) => mxFromCache(address, a.now) });
  if ("error" in done) return { outcome: "skipped", detail: "no_sequence" };
  if (done.entered) return { outcome: "done" };
  if (done.waiting) return { outcome: "queued" };
  // Left out by the sequence's own admission: why, as admission decided it, so the journey's map can say it.
  return { outcome: "skipped", detail: done.preview.people[0]?.why ?? "left_out" };
}

// ---- lines, release, send back ----------------------------------------------------------------------------------

/** A person's enrolment print as it stands NOW (DESIGN 9.2): the address Fennec holds, the mailbox, the live
 *  version's print, their frozen parts with the foot the rule that applies would add today. Whatever a panel drew,
 *  this is what the release compares it against, so a change that alters what goes makes the drawn print stale. */
export async function enrolmentPrintNow(dbx: DbOrTx, row: EnrolmentRow, liveFingerprint: string, opts: { postalAddress?: string | null } = {}): Promise<string> {
  return (await enrolmentNow(dbx, row, liveFingerprint, opts)).print;
}

/** What would go to a person NOW, with its print: the frozen parts a release fixes (the foot as the rule that applies
 *  adds it today, the sender and the signature as they stand) and the address Fennec holds. */
export async function enrolmentNow(dbx: DbOrTx, row: EnrolmentRow, liveFingerprint: string, opts: { postalAddress?: string | null } = {}): Promise<{ print: string; frozen: EnrolmentRow["frozen"]; address: string | null; mailboxAddress: string | null }> {
  const [contact] = row.contactId ? await dbx.select({ email: contactsTable.email }).from(contactsTable).where(eq(contactsTable.id, row.contactId)).limit(1) : [];
  const [mailbox] = row.mailboxId ? await dbx.select({ signature: outreachMailboxes.signature, address: outreachMailboxes.address, ownerName: users.name }).from(outreachMailboxes).innerJoin(users, eq(users.id, outreachMailboxes.ownerId)).where(eq(outreachMailboxes.id, row.mailboxId)).limit(1) : [];
  const { versionId, rule } = await ruleFor(dbx, row.region);
  const [settings] = await dbx.select({ outreachSourceWords: instanceSettings.outreachSourceWords, outreachPrivacyUrl: instanceSettings.outreachPrivacyUrl }).from(instanceSettings).limit(1);
  const senderName = mailbox?.ownerName ?? mailbox?.address ?? row.frozen.sender_name ?? "";
  const foot = footFor(rule, versionId, { signature: mailbox?.signature ?? "", senderName, contactId: row.contactId ?? "", settings: settings ?? { outreachSourceWords: {}, outreachPrivacyUrl: null }, postalAddress: opts.postalAddress ?? (await companyAddress(dbx)) });
  const frozen = { ...row.frozen, sender_name: senderName, signature: identityOf(mailbox?.signature ?? row.frozen.signature ?? "", senderName), ...(foot.postalMissing ? {} : { foot: { lines: foot.lines, rule_version_id: versionId } }) };
  const address = (contact?.email ?? row.address ?? "").trim().toLowerCase() || null;
  return { print: enrolmentPrint({ contactId: row.contactId, address, mailboxId: row.mailboxId, versionPrint: liveFingerprint, decision: row.frozen.decision ?? "allowed", basis: row.basis, frozen }), frozen, address, mailboxAddress: mailbox?.address ?? null };
}

/** The sender's identity line as admission freezes it: their signature, or their name when none is set. */
const identityOf = (signature: string, senderName: string): string => signature.trim() || senderName;

/**
 * The version print a waiting person's release is bound to: someone already running who waits for a rule change keeps
 * their own version (DESIGN 9.4); everyone else goes on the live one, so a publish since the ask changes what goes (9.2).
 */
async function versionPrintFor(dbx: DbOrTx, w: EnrolmentRow, liveFingerprint: string): Promise<string> {
  if (w.heldBy !== "rule_change") return liveFingerprint;
  return (await dbx.select({ fingerprint: sequenceVersions.fingerprint }).from(sequenceVersions).where(eq(sequenceVersions.id, w.versionId)).limit(1))[0]?.fingerprint ?? "";
}

/** Waiting people who are not held for the hand-over's Start (the Start lets those in: `letHandoverIn`). */
const notHandoverHeld = sql`${enrolments.heldBy} IS DISTINCT FROM 'handover'`;

/**
 * Where a person let in goes on: someone handed over from Fennec keeps their own step where the version has it and
 * goes no earlier than their own date (the earlier steps Fennec sent), as the tick does; anyone else starts at the
 * first step, now.
 */
function goesOnAt(w: EnrolmentRow, live: { definition: SequenceDefinition }, now: Date): { stepId: string; nextAt: Date } {
  const first = live.definition.steps[0]!.id;
  if (w.enteredVia !== "handover") return { stepId: first, nextAt: now };
  return { stepId: w.stepId && live.definition.steps.some((st) => st.id === w.stepId) ? w.stepId : first, nextAt: w.nextAt && w.nextAt > now ? w.nextAt : now };
}

export interface WaitingPerson {
  enrolment: EnrolmentRow;
  name: string;
  email: string | null;
  /** The print of what would go to them now: what a release from this drawing is bound to. */
  print: string;
  /** The email they would get next, as it goes, foot included: the words with their fields, and what fills them. */
  next: { subject: string | null; body: string; values: MergeValues; signature: string; foot: string[]; from: string; to: string } | null;
  /** The rest of their road, one line each. */
  then: string[];
  /** An ask for a customer or someone in an open deal: the sentence a person decides on. A release lets them in only when it names them. */
  inDeal: string | null;
}

/**
 * Everyone waiting to be let in to a sequence, as People draws them (DESIGN 9.2): each person's next email as it would
 * go NOW (the live version's, or for a rule change their own version's step), foot included, with the print of exactly
 * that, and the batch print over the drawn pairs. A release posts these prints, never the one stored at the ask.
 */
export async function waitingNow(dbx: DbOrTx, sequenceId: string, limit = 100): Promise<{ people: WaitingPerson[]; batchPrint: string }> {
  const [live] = await dbx.select().from(sequenceVersions).where(and(eq(sequenceVersions.sequenceId, sequenceId), eq(sequenceVersions.state, "live"))).limit(1);
  // People held for the hand-over's Start are the Start's to let in, never People's (review N1).
  const rows = await dbx.select().from(enrolments).where(and(eq(enrolments.sequenceId, sequenceId), eq(enrolments.state, "waiting"), notHandoverHeld)).orderBy(enrolments.createdAt, enrolments.id).limit(limit);
  const people: WaitingPerson[] = [];
  for (const w of rows) {
    const now = await enrolmentNow(dbx, w, await versionPrintFor(dbx, w, live?.fingerprint ?? ""));
    const [contact] = w.contactId ? await dbx.select().from(contactsTable).where(eq(contactsTable.id, w.contactId)).limit(1) : [];
    const name = contact?.firstName || contact?.email?.split("@")[0] || w.address || "Someone";
    const def = w.heldBy === "rule_change" || !live ? ((await dbx.select({ definition: sequenceVersions.definition }).from(sequenceVersions).where(eq(sequenceVersions.id, w.versionId)).limit(1))[0]?.definition ?? null) : live.definition;
    let next: WaitingPerson["next"] = null;
    let then: string[] = [];
    if (def) {
      const days = stepDays(def);
      // Someone handed over from Fennec goes on at their own step (the earlier ones Fennec sent): the next email from it.
      const own = w.enteredVia === "handover" ? def.steps.findIndex((st) => st.id === w.stepId) : -1;
      const at = w.heldBy === "rule_change" ? def.steps.findIndex((st) => st.id === w.stepId && st.kind === "email") : own >= 0 ? def.steps.findIndex((st, i) => i >= own && st.kind === "email") : -1;
      const index = at >= 0 || own >= 0 ? at : def.steps.findIndex((st) => st.kind === "email");
      const step = index >= 0 ? def.steps[index] : undefined;
      if (step && step.kind === "email") {
        const { subject, body } = versionText(step, now.frozen.variants?.[step.id] ?? "a");
        const values = valuesFor({ firstName: contact?.firstName ?? null, lastName: contact?.lastName ?? null, company: contact?.company ?? null }, (contact?.fennecRecord as { jobTitle?: string | null } | null)?.jobTitle ?? null, now.frozen, step.id);
        const sameThread = step.thread === "same" && index > 0;
        // A rule that asks first: their first email goes as the one ask (B4), so that is what is drawn.
        const askWords = w.heldBy !== "rule_change" && w.frozen.decision === "ask_once" ? (await ruleFor(dbx, w.region)).rule.must_carry.consent_ask : null;
        next = { subject: sameThread ? null : subject, body: askWords ? askText(askWords, ASK_COPY.linkShown) : body, values, signature: now.frozen.signature ?? "", foot: now.frozen.foot?.lines ?? [], from: `${now.frozen.sender_name ?? ""} <${now.mailboxAddress ?? ""}>`.trim(), to: now.address ?? name };
      }
      const from = index >= 0 ? index + 1 : Math.max(own, 0);
      then = def.steps.slice(from).map((step, j) => stepLine(step, days[from + j]!));
    }
    people.push({ enrolment: w, name, email: contact?.email ?? w.address, print: now.print, next, then, inDeal: w.frozen.in_deal ?? null });
  }
  return { people, batchPrint: askPrint(people.map((p) => ({ id: p.enrolment.id, print: p.print }))) };
}

/**
 * A person's own lines, before their release only (DESIGN 6.5): "Lines are fixed once a person is let in." Someone
 * waiting after a rule change was let in already, so nobody edits theirs. While the hold is on, a tool writes lines
 * only for someone who waits for a person (`held_by = 'ask'`): the day's limit, the handover's Start and a rule's entry
 * let people in without anyone reading their first message again.
 */
export async function setLines(db: Db, by: User, enrolmentId: string, lines: Record<string, string>, via: Via, now: Date = new Date()): Promise<Refused | { enrolment: EnrolmentRow }> {
  for (const [stepId, line] of Object.entries(lines)) {
    if (typeof line !== "string" || line.length > SEQUENCE_LIMITS.line) return { error: ENROL_WORDS.lineLong };
    if (!/^[a-z0-9_:]+$/.test(stepId)) return { error: ENROL_WORDS.lineLong };
  }
  const held = await mustAsk(db, by, via);
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(enrolments).where(eq(enrolments.id, enrolmentId)).for("update").limit(1);
    if (!row) return { error: ENROL_WORDS.notWaiting };
    if (row.state !== "waiting" || row.heldBy === "rule_change") return { error: ENROL_WORDS.linesFixed };
    if (held && row.heldBy !== "ask") return { error: ENROL_WORDS.linesHeld };
    const frozen = { ...row.frozen, lines: { ...(row.frozen.lines ?? {}), ...lines } };
    const [live] = await tx.select({ fingerprint: sequenceVersions.fingerprint }).from(sequenceVersions).where(eq(sequenceVersions.id, row.versionId)).limit(1);
    const print = await enrolmentPrintNow(tx, { ...row, frozen }, live?.fingerprint ?? "");
    const [next] = await tx.update(enrolments).set({ frozen, print, linesBy: by.kind === "agent" ? "agent" : "person" }).where(eq(enrolments.id, enrolmentId)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.lines_set", targetType: "enrolment", targetId: enrolmentId });
    return { enrolment: next! };
  });
}

export interface ReleasePick {
  id: string;
  print: string;
}

export interface ReleaseAnswer {
  released: number;
  /** People not released because less now goes (do-not-mail, stopped, a rule now refusing): never stale, never blocking. */
  heldForLess: Array<{ name: string; why: string }>;
  /** People whose drawn print went stale: refused, each with the sentence; the rest went. */
  stale: Array<{ name: string; why: string }>;
}

/**
 * A member who can use Growth lets waiting people in, on the sequence's page, against exactly the prints drawn
 * (DESIGN 9.2): each pick against its own print; "Let all in" against the batch print of the people the panel drew
 * (`drew`, their ids, which the panel has). A person whose first message changed since the draw is refused stale and
 * the rest go; a change that only means less goes (do-not-mail, stopped, a rule now refusing) simply leaves that
 * person out, and the answer says why. Someone asked for who is a customer or in an open deal stays waiting, with the
 * sentence, unless `evenInDeal` names their enrolment. Never a tool's.
 */
export async function releaseEnrolments(db: Db, by: User, sequenceId: string, picks: ReleasePick[] | { all: string; drew?: string[] }, now: Date = new Date(), evenInDeal: readonly string[] = []): Promise<Refused | ReleaseAnswer> {
  if (by.kind === "agent") return { error: ENROL_WORDS.manage };
  // The booking link of everyone who might go, asked of Arctic before the transaction (A8).
  const [liveDef] = await db.select({ definition: sequenceVersions.definition }).from(sequenceVersions).where(and(eq(sequenceVersions.sequenceId, sequenceId), eq(sequenceVersions.state, "live"))).limit(1);
  const links = liveDef && usesBookingLink(liveDef.definition) ? await bookingLinks(db, (await db.select({ mailboxId: enrolments.mailboxId }).from(enrolments).where(and(eq(enrolments.sequenceId, sequenceId), eq(enrolments.state, "waiting")))).map((r) => r.mailboxId)) : null;
  return db.transaction(async (tx) => {
    const [sequence] = await tx.select().from(sequencesTable).where(eq(sequencesTable.id, sequenceId)).for("update").limit(1);
    if (!sequence) return { error: ENROL_WORDS.notLive };
    const [live] = await tx.select({ id: sequenceVersions.id, fingerprint: sequenceVersions.fingerprint, definition: sequenceVersions.definition }).from(sequenceVersions).where(and(eq(sequenceVersions.sequenceId, sequenceId), eq(sequenceVersions.state, "live"))).limit(1);
    // Whoever is let in goes on the version whose print they were shown: the live one (a rule change's keep their own),
    // at the step and date `goesOnAt` names.
    const onLive = (w: EnrolmentRow, at: Date) => (live ? { versionId: live.id, ...goesOnAt(w, live, at) } : {});
    const waiting = await tx.select().from(enrolments).where(and(eq(enrolments.sequenceId, sequenceId), eq(enrolments.state, "waiting"), notHandoverHeld)).for("update").orderBy(enrolments.createdAt);
    const known = new Map(waiting.map((w) => [w.id, w]));
    // What would go to each person now, against the version they would go on: the print a panel drawn now shows.
    const nowOf = new Map<string, Awaited<ReturnType<typeof enrolmentNow>>>();
    const takeNow = async (w: EnrolmentRow) => {
      if (!nowOf.has(w.id)) nowOf.set(w.id, await enrolmentNow(tx, w, await versionPrintFor(tx, w, live?.fingerprint ?? "")));
      return nowOf.get(w.id)!;
    };
    let chosen: EnrolmentRow[];
    let givenPrints = new Map<string, string>();
    if (Array.isArray(picks)) {
      for (const p of picks) if (!known.has(p.id)) return { error: ENROL_WORDS.notWaiting };
      chosen = picks.map((p) => known.get(p.id)!);
      givenPrints = new Map(picks.map((p) => [p.id, p.print]));
    } else {
      // "Let all in" is bound to the prints the panel drew of what would go then (never the print stored at the ask, which
      // a publish or a changed signature leaves behind for good): exactly the people drawn, each as they stand now.
      const drew = picks.drew ?? waiting.map((w) => w.id);
      chosen = drew.map((id) => known.get(id)).filter((w): w is EnrolmentRow => w !== undefined);
      const pairs: Array<{ id: string; print: string }> = [];
      for (const w of chosen) pairs.push({ id: w.id, print: (await takeNow(w)).print });
      if (askPrint(pairs) !== picks.all) return { error: ENROL_WORDS.personChanged };
      givenPrints = new Map(pairs.map((p) => [p.id, p.print]));
    }
    // The do-not-mail list as it stands for the chosen people only (an entry taken off it no longer holds them).
    const chosenContacts = chosen.map((w) => w.contactId).filter((v): v is string => v !== null);
    const chosenEmails = chosenContacts.length ? (await tx.select({ email: contactsTable.normalizedEmail }).from(contactsTable).where(inArray(contactsTable.id, chosenContacts))).map((c) => c.email) : [];
    const stopped = new Set((await liveSuppressions(tx, chosenEmails)).keys());
    let room = sequence.dailyNew - (await startedToday(tx, sequenceId, now));
    let released = 0;
    const heldForLess: Array<{ name: string; why: string }> = [];
    const stale: Array<{ name: string; why: string }> = [];
    const chosenInDeal: string[] = [];
    for (const w of chosen) {
      const [contact] = w.contactId ? await tx.select({ email: contactsTable.email, normalized: contactsTable.normalizedEmail, name: contactsTable.firstName }).from(contactsTable).where(eq(contactsTable.id, w.contactId)).limit(1) : [];
      const name = contact?.name || contact?.email?.split("@")[0] || w.address || "Someone";
      const running = w.heldBy === "rule_change";
      const { frozen: { in_deal: fact, ...frozenNow }, ...rest } = await takeNow(w);
      const now_ = { ...rest, frozen: frozenNow };
      const nowPrint = now_.print;
      if (nowPrint !== givenPrints.get(w.id)) {
        stale.push({ name, why: ENROL_WORDS.personChanged });
        continue;
      }
      if (contact && stopped.has(contact.normalized)) {
        heldForLess.push({ name, why: ADMIT_WORDS.doNotMail(name) });
        continue;
      }
      if (fact && !evenInDeal.includes(w.id)) {
        heldForLess.push({ name, why: ENROL_WORDS.decideInDeal(fact) });
        continue;
      }
      if (fact && w.contactId) chosenInDeal.push(w.contactId);
      if (running) {
        // Their next email goes with the foot the rule now asks for: what they saw is what is fixed.
        await tx.update(enrolments).set({ state: "active", heldBy: null, releasedPrint: nowPrint, print: nowPrint, frozen: now_.frozen }).where(eq(enrolments.id, w.id));
        released++;
        continue;
      }
      if (room <= 0) {
        heldForLess.push({ name, why: ENROL_WORDS.dailyLimit });
        // Released, waiting only for a day's room: what they were shown is what the engine checks when it lets them in.
        // Their own date stays theirs: the tick starts them no earlier than it.
        const at = live ? { versionId: live.id, stepId: goesOnAt(w, live, now).stepId } : {};
        await tx.update(enrolments).set({ heldBy: "daily_limit", print: nowPrint, frozen: now_.frozen, address: now_.address ?? w.address, ...at }).where(eq(enrolments.id, w.id));
        continue;
      }
      await tx.update(enrolments).set({ state: "active", heldBy: null, releasedBy: by.id, releasedAt: now, releasedPrint: nowPrint, frozen: withBookingLink(now_.frozen, links, w.mailboxId, w.id), nextAt: now, address: now_.address ?? w.address, ...onLive(w, now) }).where(eq(enrolments.id, w.id));
      await enrolmentsStarted(tx, [w.id], now);
      released++;
      room--;
    }
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.people_released", targetType: "sequence", targetId: sequenceId, meta: { released, heldForLess: heldForLess.length, stale: stale.length, ...inDealMeta(chosenInDeal) } });
    await settlePeople(tx, sequenceId);
    return { released, heldForLess, stale };
  });
}

/** Nobody waits on a person for this sequence any more: its "People wait to enter" is read for every manager. */
async function settlePeople(tx: DbOrTx, sequenceId: string): Promise<void> {
  const [left] = await tx.select({ id: enrolments.id }).from(enrolments).where(and(eq(enrolments.sequenceId, sequenceId), eq(enrolments.state, "waiting"), inArray(enrolments.heldBy, ["ask", "entries_off"]))).limit(1);
  if (!left) await settleAsks(tx, { topic: "asks", groupKey: `sequence:${sequenceId}:people` });
}

/** A person sends waiting people back, with a note for whoever asked (DESIGN 9.2). */
export async function sendBackEnrolments(db: Db, by: User, enrolmentIds: string[], note: string | null, now: Date = new Date()): Promise<Refused | { sentBack: number }> {
  if (by.kind === "agent") return { error: ENROL_WORDS.manage };
  if (typeof note === "string" && note.length > 500) return { error: ENROL_WORDS.noteLong };
  return db.transaction(async (tx) => {
    let sentBack = 0;
    for (const id of enrolmentIds) {
      const [row] = await tx.select().from(enrolments).where(eq(enrolments.id, id)).for("update").limit(1);
      if (!row || row.state !== "waiting") continue;
      await tx.update(enrolments).set({ state: "stopped", stopReason: "left_out", stoppedAt: now, stoppedBy: by.id, stoppedVia: "screen", heldBy: null, sentBackBy: by.id, sentBackAt: now, sentBackNote: note }).where(eq(enrolments.id, id));
      sentBack++;
      if (row.enteredVia === "tool") await tellPerson(tx, row.enteredBy, { topic: "answers", tone: "warning", title: `${by.name || "A person"} sent back people you asked to add to a sequence`, body: note, href: `/outreach/${row.sequenceId}#people`, groupKey: `sequence:${row.sequenceId}:people:answer` }, by.id, true);
      await settlePeople(tx, row.sequenceId);
    }
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.people_sent_back", targetType: "enrolment", targetId: enrolmentIds[0] ?? "", meta: { n: sentBack } });
    return { sentBack };
  });
}

// ---- the doors anyone may use -----------------------------------------------------------------------------------

export type EnrolmentOutcome = "replied_linkedin" | "replied_other" | "booked" | "connected_linkedin";

/** One enrolment ended through `stopFor`, with its reason: stopping is anyone's and never held. */
async function endOne(db: Db, by: User, enrolmentId: string, reason: "person" | "removed", via: "screen" | "tool", now: Date): Promise<Refused | { stopped: true }> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ id: enrolments.id, state: enrolments.state }).from(enrolments).where(eq(enrolments.id, enrolmentId)).limit(1);
    if (!row) return { error: ENROL_WORDS.notWaiting };
    if (row.state === "stopped" || row.state === "finished") return { error: ENROL_WORDS.stopOnlyLive };
    await stopFor(tx, { enrolmentId }, reason, { userId: by.id, via }, { at: now });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: reason === "removed" ? "outreach.enrolment_removed" : "outreach.enrolment_stopped", targetType: "enrolment", targetId: enrolmentId, meta: { via } });
    return { stopped: true as const };
  });
}

/** Stop one person's enrolment (DESIGN 6.5): anyone's, never held; "a person stopped them". */
export async function stopEnrolment(db: Db, by: User, enrolmentId: string, via: "screen" | "tool", now: Date = new Date()): Promise<Refused | { stopped: true }> {
  return endOne(db, by, enrolmentId, "person", via, now);
}

/** Pause one person's enrolment (an out-of-office's return date is the engine's own pause, C4): never held. */
export async function pauseEnrolment(db: Db, by: User, enrolmentId: string, now: Date = new Date()): Promise<Refused | { enrolment: EnrolmentRow }> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(enrolments).where(eq(enrolments.id, enrolmentId)).for("update").limit(1);
    if (!row || row.state !== "active") return { error: ENROL_WORDS.stopOnlyLive };
    const [next] = await tx.update(enrolments).set({ state: "paused" }).where(eq(enrolments.id, enrolmentId)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.enrolment_paused", targetType: "enrolment", targetId: enrolmentId });
    void now;
    return { enrolment: next! };
  });
}

/**
 * A person resumes one paused person on screen (DESIGN 9: a tool never resumes what was paused): their pause by a
 * member, a tool, the company rule or an out-of-office ends, and their next step falls due when it was going to, or now
 * if that time passed while they were paused.
 */
export async function resumeEnrolment(db: Db, by: User, enrolmentId: string, via: Via, now: Date = new Date()): Promise<Refused | { enrolment: EnrolmentRow }> {
  if (by.kind === "agent" || via === "tool") return { error: ENROL_WORDS.resumeOnScreen };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(enrolments).where(eq(enrolments.id, enrolmentId)).for("update").limit(1);
    if (!row || row.state !== "paused") return { error: ENROL_WORDS.resumeOnlyPaused };
    const nextAt = row.nextAt && row.nextAt.getTime() > now.getTime() ? row.nextAt : now;
    const [next] = await tx.update(enrolments).set({ state: "active", pausedUntil: null, nextAt: row.stepId ? nextAt : row.nextAt }).where(eq(enrolments.id, enrolmentId)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.enrolment_resumed", targetType: "enrolment", targetId: enrolmentId });
    return { enrolment: next! };
  });
}

/** Take one person out of a sequence entirely (their row stays, stopped as removed): anyone's, never held. */
export async function removeFromSequence(db: Db, by: User, enrolmentId: string, via: "screen" | "tool", now: Date = new Date()): Promise<Refused | { stopped: true }> {
  return endOne(db, by, enrolmentId, "removed", via, now);
}

/** Record what happened with a person by hand (DESIGN 6.5): a reply or a booking stops them at once through
 *  `stopFor`; "connected on LinkedIn" moves them on (the engine opens a waiting `message` step, C5). */
export async function recordOutcome(db: Db, by: User, enrolmentId: string, outcome: EnrolmentOutcome, via: "screen" | "tool" = "screen", now: Date = new Date()): Promise<Refused | { enrolment: EnrolmentRow }> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(enrolments).where(eq(enrolments.id, enrolmentId)).for("update").limit(1);
    if (!row || !["waiting", "active", "paused"].includes(row.state)) return { error: ENROL_WORDS.stopOnlyLive };
    const stopReason = outcome === "booked" ? "booked" : outcome === "replied_linkedin" || outcome === "replied_other" ? "replied" : null;
    if (stopReason) await stopFor(tx, { enrolmentId }, stopReason, { userId: by.id, via }, { at: now });
    else await markConnected(tx, enrolmentId, now);
    const [next] = await tx.select().from(enrolments).where(eq(enrolments.id, enrolmentId)).limit(1);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.outcome_recorded", targetType: "enrolment", targetId: enrolmentId, meta: { outcome, via } });
    return { enrolment: next! };
  });
}
