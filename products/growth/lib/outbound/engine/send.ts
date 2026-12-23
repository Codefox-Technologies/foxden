import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { suppressAddresses } from "@/lib/audience/suppressions";
import { companyAddress } from "@/lib/company/address";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { contacts, enrolments, enrolmentSteps, instanceSettings, outreachDomains, outreachMailboxes, outreachMessages, sequences, sequenceVersions, suppressions, type EnrolmentRow, type EnrolmentStepRow } from "@/lib/db/schema";
import { readBeforeSend } from "@/lib/fennec/gate";
import { nudgeFennec } from "@/lib/fennec/report";
import { adminAnswered } from "@/lib/settings/workspace";
import { newId } from "@/lib/ids";
import { footFor } from "../admit";
import { takeSend } from "../allowance";
import type { EmailStep, SequenceDefinition } from "../definition";
import { enrolmentNow, valuesFor } from "../enrol";
import { composeOutreach, outreachText, replySubject } from "../mail/compose";
import { OutreachMailError, type MailboxProvider, type MailboxRef, type SentMessage } from "../mail/provider";
import { providerFor } from "../mail/providers";
import { fillFields } from "../merge";
import { askMessage, askState, latestAgreement } from "../ask";
import { decide } from "../rules/decide";
import { ruleFor } from "../rules/store";
import { stopUrl } from "../tokens";
import { trackBody, trackingFor } from "../tracking";
import { versionText } from "../variants";
import { outreachSent } from "../events";
import { ENGINE_WORDS, FOOT_WORDS } from "../words";
import { moveOn } from "./advance";
import { stopFor } from "./stop";
import { supportHolds, type SupportAsk } from "./support";
import { gapAfter } from "./window";

/**
 * Exactly once. The step is claimed in one transaction against everything that could stop it, and the message is
 * built from what was frozen at release. A send whose outcome is unclear is never sent again blind: the mailbox's
 * Sent folder is asked for its Message-ID first, and only a provider that answers "not there" gets it again, with the
 * same Message-ID.
 */

/** A worker that dies holding one leaves it to the next tick, which looks in Sent first. */
export const CLAIM_MS = 2 * 60_000;
/** A mailbox that has not been read in this long sends nothing: one that cannot read replies must not write. */
export const SYNC_FRESH_MS = 120_000;
/** After this long the engine stops looking, and a person decides. */
export const IN_DOUBT_DECIDES_MS = 23 * 3_600_000;

export type SendOutcome =
  | { outcome: "sent"; providerId: string }
  | { outcome: "in_doubt" }
  | { outcome: "waits"; why: string }
  | { outcome: "held"; why: string }
  | { outcome: "stopped"; why: string }
  | { outcome: "nothing" };

export interface SendDeps {
  now?: Date;
  provider?: (m: MailboxRef) => MailboxProvider | null;
  fennec?: (db: Db) => Promise<{ go: true } | { go: false; reason: string }>;
  support?: SupportAsk;
}

interface Claimed {
  step: EnrolmentStepRow;
  enrolment: EnrolmentRow;
  mailbox: MailboxRef & { ownerName: string };
  day: string;
  raw: string;
  text: string;
  subject: string;
  messageId: string;
  first: boolean;
  def: SequenceDefinition;
  zone: string;
}

const dayOf = (d: Date): string => d.toISOString().slice(0, 10);

/** The stop line's address left out (its words stay): what a person released. */
const STOP_LINE_HEAD = FOOT_WORDS.stopLine("");
const footWords = (lines: readonly string[]): string[] => lines.map((l) => (l.startsWith(STOP_LINE_HEAD) ? STOP_LINE_HEAD : l));

/** Only when nothing was handed over. */
async function giveBack(tx: DbOrTx, mailboxId: string, day: string): Promise<void> {
  await tx.execute(sql`UPDATE outreach_mailbox_days SET sent = sent - 1 WHERE mailbox_id = ${mailboxId} AND day = ${day} AND sent > 0`);
}

async function backToDue(db: Db, c: Claimed, at: Date, why: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(enrolmentSteps).set({ state: "due", claimedUntil: null, dueAt: at, skipReason: why }).where(and(eq(enrolmentSteps.id, c.step.id), eq(enrolmentSteps.state, "claimed")));
    await giveBack(tx, c.mailbox.id, c.day);
  });
}

async function pauseMailbox(tx: DbOrTx, mailboxId: string, reason: "blocked" | "connection", at: Date): Promise<void> {
  await tx
    .update(outreachMailboxes)
    .set({ state: "paused", pausedReason: reason, pausedAt: at, rampWeeksBack: sql`${outreachMailboxes.rampWeeksBack} + 1` })
    .where(and(eq(outreachMailboxes.id, mailboxId), eq(outreachMailboxes.state, "active")));
}

async function markSent(db: Db, c: Claimed, sent: SentMessage, at: Date): Promise<void> {
  await db.transaction(async (tx) => {
    // The enrolment first, as the erase takes it (then its steps), so the two never wait on each other. The contact,
    // address and words are written only while they exist: an erase that committed during the send withdrew this step.
    await tx.select({ id: enrolments.id }).from(enrolments).where(eq(enrolments.id, c.enrolment.id)).for("update");
    const [person] = c.enrolment.contactId ? await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, c.enrolment.contactId)) : [];
    const theirs = person !== undefined;
    const [moved] = await tx
      .update(enrolmentSteps)
      .set({ state: "sent", providerId: sent.providerId, text: theirs ? c.text : null, claimedUntil: null, doneAt: at, doneVia: "system", skipReason: null })
      .where(and(eq(enrolmentSteps.id, c.step.id), sql`${enrolmentSteps.state} IN ('claimed', 'in_doubt')`))
      .returning({ id: enrolmentSteps.id });
    if (!moved) return;
    await tx.insert(outreachMessages).values({
      id: newId("oms"),
      mailboxId: c.mailbox.id,
      enrolmentId: c.enrolment.id,
      contactId: person?.id ?? null,
      stepRowId: c.step.id,
      direction: "out",
      messageId: c.messageId,
      inReplyTo: c.enrolment.thread?.message_id && !c.first ? c.enrolment.thread.message_id : null,
      providerId: sent.providerId,
      providerThread: sent.threadId,
      fromAddress: c.mailbox.address,
      toAddress: theirs ? c.enrolment.address : null,
      subject: theirs ? c.subject : null,
      text: theirs ? c.text : null,
      at,
    });
    if (c.first && theirs) await tx.update(enrolments).set({ thread: { message_id: c.messageId, provider_thread: sent.threadId, subject: c.subject } }).where(eq(enrolments.id, c.enrolment.id));
    // Never its words; nobody is named once they were erased.
    if (theirs) await outreachSent(tx, { stepRowId: c.step.id, enrolmentId: c.enrolment.id, sequenceId: c.enrolment.sequenceId, contactId: person!.id, step: c.def.steps.findIndex((s) => s.id === c.step.stepId) + 1 || 1, at });
    // A stop that came while the provider held it ends them; the step that went stays sent.
    const [now] = await tx.select({ state: enrolments.state, stepId: enrolments.stepId }).from(enrolments).where(eq(enrolments.id, c.enrolment.id)).for("update");
    if (now?.state === "active" && now.stepId === c.step.stepId) await moveOn(tx, { id: c.enrolment.id, stepId: c.step.stepId, region: c.enrolment.region }, c.def, c.zone, at);
    await nudgeFennec(tx, "outreach");
  });
}

/**
 * The provider may have it: looked for again each minute, never sent blind. A claim an erase withdrew during the send
 * stays withdrawn, its words unwritten.
 */
async function markInDoubt(db: Db, c: Claimed, at: Date): Promise<void> {
  await db.update(enrolmentSteps).set({ state: "in_doubt", inDoubtAt: at, claimedUntil: new Date(at.getTime() + 60_000), text: c.text }).where(and(eq(enrolmentSteps.id, c.step.id), eq(enrolmentSteps.state, "claimed")));
}

async function claim(db: Db, stepRowId: string, now: Date): Promise<Claimed | Exclude<SendOutcome, { outcome: "sent" } | { outcome: "in_doubt" }>> {
  return db.transaction(async (tx) => {
    const [step] = await tx.select().from(enrolmentSteps).where(eq(enrolmentSteps.id, stepRowId)).for("update");
    if (!step || step.kind !== "email") return { outcome: "nothing" as const };
    const [enrolment] = await tx.select().from(enrolments).where(eq(enrolments.id, step.enrolmentId)).for("update");
    if (!enrolment) return { outcome: "nothing" as const };
    // Settled once its lease has lapsed, and settling takes the lease, so two settle jobs never both look in Sent, find
    // nothing and hand it over again.
    const settling = (step.state === "in_doubt" || step.state === "claimed") && step.claimedUntil !== null && step.claimedUntil.getTime() <= now.getTime();
    if (!settling && (step.state !== "due" || step.dueAt.getTime() > now.getTime())) return { outcome: "nothing" as const };
    if (!settling && enrolment.state !== "active") return { outcome: "nothing" as const };
    const [sequence] = await tx.select().from(sequences).where(eq(sequences.id, enrolment.sequenceId));
    const [version] = await tx.select({ definition: sequenceVersions.definition, fingerprint: sequenceVersions.fingerprint }).from(sequenceVersions).where(eq(sequenceVersions.id, enrolment.versionId));
    if (!sequence || !version) return { outcome: "nothing" as const };
    if (!settling && sequence.state !== "live") return { outcome: "waits" as const, why: ENGINE_WORDS.sequencePaused };
    const def = version.definition;
    // A step that can never go is withdrawn, never left due: the tick picks the oldest due email of each mailbox, so it
    // would hold that mailbox's turn for good.
    const never = async () => {
      await tx.update(enrolmentSteps).set({ state: "withdrawn", claimedUntil: null, skipReason: ENGINE_WORDS.cannotGo }).where(and(eq(enrolmentSteps.id, step.id), inArray(enrolmentSteps.state, ["due", "claimed", "in_doubt"])));
      return { outcome: "nothing" as const };
    };
    const def_step = def.steps.find((s): s is EmailStep => s.id === step.stepId && s.kind === "email");
    if (!def_step || !enrolment.mailboxId || !enrolment.address) return never();
    const [box] = await tx
      .select({ id: outreachMailboxes.id, address: outreachMailboxes.address, provider: outreachMailboxes.provider, state: outreachMailboxes.state, syncedAt: outreachMailboxes.syncedAt, domain: outreachDomains.domain, signature: outreachMailboxes.signature })
      .from(outreachMailboxes)
      .innerJoin(outreachDomains, eq(outreachDomains.id, outreachMailboxes.domainId))
      .where(eq(outreachMailboxes.id, enrolment.mailboxId));
    if (!box) return never();
    const [contact] = enrolment.contactId ? await tx.select().from(contacts).where(eq(contacts.id, enrolment.contactId)) : [];
    if (!contact) return never();
    const zone = sequence.timeZone;
    // Today for a new claim; for one being settled, the day its claim took its place on.
    const day = settling && step.claimedOn ? step.claimedOn : dayOf(now);
    let frozen = enrolment.frozen;
    const variant = frozen.variants?.[step.stepId] ?? "a";
    const values = valuesFor({ firstName: contact.firstName, lastName: contact.lastName, company: contact.company }, (contact.fennecRecord as { jobTitle?: string | null } | null)?.jobTitle ?? null, frozen, step.stepId);
    const words = versionText(def_step, variant);
    // The rule that applies NOW. One claim at a time per person past this point, so two sequences' emails cannot both go
    // as the one ask.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ask:${contact.id}`}))`);
    const current = await ruleFor(tx, enrolment.region);
    const agreed = await latestAgreement(tx, contact.id, "outreach");
    const decision = decide(
      { name: contact.firstName ?? contact.email, region: enrolment.region, addressKind: enrolment.addressKind, soleTrader: null, subscriber: enrolment.subscriber, basis: agreed?.state === "granted" ? "consented" : enrolment.basis, ask: await askState(tx, contact.id) },
      { kind: "email", at: now },
      current.rule,
    );
    const asking = decision.answer === "ask_once" ? await askMessage(tx, { enrolmentId: enrolment.id, contactId: contact.id }, env().BASE_URL) : null;
    const body = asking ? { text: asking.text, missing: [] as string[] } : fillFields(words.body, values);
    const first = def_step.thread === "new" && !enrolment.thread;
    const subject = def_step.thread === "same" && enrolment.thread ? replySubject(enrolment.thread.subject) : fillFields(words.subject ?? enrolment.thread?.subject ?? "", values).text;
    const messageId = step.messageId ?? `<${step.id}@${box.domain}>`;
    // Only where the version counts opens or clicks and the rule allows it. The signature and the foot are never
    // rewritten. The step keeps the text as the person wrote it, so a member reading the thread in Growth never follows a
    // counted link.
    const build = async (track: { opens: boolean; clicks: boolean }) => {
      const rest = outreachText("", frozen.signature ?? "", frozen.foot?.lines ?? []);
      const tracked = trackBody({ stepRowId: step.id, text: body.text.trim(), opens: track.opens, clicks: track.clicks, tail: rest ? `\n\n${rest}` : "" });
      const raw = await composeOutreach({
        from: { name: frozen.sender_name ?? box.address, address: box.address },
        to: enrolment.address!,
        subject,
        messageId,
        inReplyTo: first || !enrolment.thread ? null : enrolment.thread.message_id,
        references: first || !enrolment.thread ? [] : [enrolment.thread.message_id],
        body: tracked.text,
        signature: frozen.signature ?? "",
        foot: frozen.foot?.lines ?? [],
        stopUrl: stopUrl(contact.id),
        date: now,
        html: tracked.html,
      });
      return { raw, links: tracked.links, tracked: tracked.tracked };
    };
    const textOf = () => [body.text.trim(), (frozen.signature ?? "").trim(), ...(frozen.foot?.lines ?? [])].filter(Boolean).join("\n\n");
    const mailbox = { id: box.id, address: box.address, provider: box.provider, ownerName: frozen.sender_name ?? box.address };
    // The caller looks in Sent first. Built again, it is built as it was claimed.
    if (settling) {
      await tx.update(enrolmentSteps).set({ claimedUntil: new Date(now.getTime() + CLAIM_MS) }).where(eq(enrolmentSteps.id, step.id));
      return { step, enrolment, mailbox, day, raw: (await build(step.tracked ? def.tracking : { opens: false, clicks: false })).raw, text: textOf(), subject, messageId, first, def, zone };
    }

    // The person's own no, whatever happened since their release.
    const [onList] = await tx.select({ email: suppressions.normalizedEmail }).from(suppressions).where(and(eq(suppressions.normalizedEmail, enrolment.address), isNull(suppressions.removedAt))).limit(1);
    if (onList) {
      await stopFor(tx, { enrolmentId: enrolment.id }, "suppressed", { userId: null, via: "system" }, { at: now });
      return { outcome: "stopped" as const, why: ENGINE_WORDS.onDoNotMail };
    }
    // A refusal stops them, never held; a different foot waits for a person.
    if (decision.answer === "refused") {
      await stopFor(tx, { enrolmentId: enrolment.id }, "rule", { userId: null, via: "system" }, { at: now });
      return { outcome: "stopped" as const, why: decision.words };
    }
    // The ask went and has no answer yet: looked at again each hour. 30 days without one end the enrolment.
    if (decision.answer === "wait") {
      await tx.update(enrolmentSteps).set({ dueAt: new Date(now.getTime() + 3_600_000), skipReason: decision.words }).where(eq(enrolmentSteps.id, step.id));
      return { outcome: "waits" as const, why: decision.words };
    }
    if (decision.answer === "ask_once" && !asking) {
      await stopFor(tx, { enrolmentId: enrolment.id }, "rule", { userId: null, via: "system" }, { at: now });
      return { outcome: "stopped" as const, why: ENGINE_WORDS.askHasNoWords };
    }
    // Recorded so `askState` finds it once it went: a rule switched on after the release turns the next email into the
    // ask too.
    if (asking && enrolment.frozen.decision !== "ask_once") {
      await tx.update(enrolments).set({ frozen: { ...enrolment.frozen, decision: "ask_once" } }).where(eq(enrolments.id, enrolment.id));
    }
    const [settings] = await tx.select().from(instanceSettings).limit(1);
    const foot = footFor(current.rule, current.versionId, { signature: box.signature, senderName: frozen.sender_name ?? box.address, contactId: contact.id, settings: settings ?? { outreachSourceWords: {}, outreachPrivacyUrl: null }, postalAddress: await companyAddress(tx) });
    // Compared without the stop line's address: a new BASE_URL or a rotated link secret changes every stop link and no
    // word a person released, so the email goes, never held.
    if (foot.postalMissing || JSON.stringify(footWords(foot.lines)) !== JSON.stringify(footWords(frozen.foot?.lines ?? []))) {
      // Foxden Admin, which holds the company's address, has not answered this process yet: the next look decides.
      if (!(await adminAnswered())) return { outcome: "waits" as const, why: ENGINE_WORDS.adminSilent };
      const seen = await enrolmentNow(tx, enrolment, version.fingerprint);
      await tx.update(enrolments).set({ state: "waiting", heldBy: "rule_change", print: seen.print, askedAt: now }).where(eq(enrolments.id, enrolment.id));
      return { outcome: "held" as const, why: ENGINE_WORDS.ruleChange };
    }
    if (JSON.stringify(foot.lines) !== JSON.stringify(frozen.foot?.lines ?? [])) {
      frozen = { ...frozen, foot: { lines: foot.lines, rule_version_id: frozen.foot?.rule_version_id ?? current.versionId } };
      await tx.update(enrolments).set({ frozen }).where(eq(enrolments.id, enrolment.id));
    }
    if (body.missing.length) {
      await tx.update(enrolmentSteps).set({ dueAt: new Date(now.getTime() + 3_600_000), skipReason: ENGINE_WORDS.lineMissing(contact.firstName ?? contact.email) }).where(eq(enrolmentSteps.id, step.id));
      return { outcome: "waits" as const, why: ENGINE_WORDS.lineMissing(contact.firstName ?? contact.email) };
    }
    if (box.state !== "active") return { outcome: "waits" as const, why: ENGINE_WORDS.mailboxNotActive };
    if (!box.syncedAt || now.getTime() - box.syncedAt.getTime() > SYNC_FRESH_MS) return { outcome: "waits" as const, why: ENGINE_WORDS.notRead };
    const [last] = await tx
      .select({ at: outreachMessages.at, stepRowId: outreachMessages.stepRowId })
      .from(outreachMessages)
      .where(and(eq(outreachMessages.mailboxId, box.id), eq(outreachMessages.direction, "out")))
      .orderBy(desc(outreachMessages.at))
      .limit(1);
    if (last && now.getTime() < last.at.getTime() + gapAfter(last.stepRowId ?? "", settings?.outreachGapMinSeconds ?? 240, settings?.outreachGapMaxSeconds ?? 540)) return { outcome: "waits" as const, why: ENGINE_WORDS.gap };
    // One guarded take (`sent < cap`).
    if (!(await takeSend(tx, box.id, now))) return { outcome: "waits" as const, why: ENGINE_WORDS.dayFull };
    const built = await build(trackingFor(def.tracking, { tracking: "tracking" in decision ? decision.tracking : "never" }));
    await tx
      .update(enrolmentSteps)
      .set({ state: "claimed", claimedUntil: new Date(now.getTime() + CLAIM_MS), claimedOn: day, attempt: sql`${enrolmentSteps.attempt} + 1`, variant, messageId, skipReason: null, tracked: built.tracked, links: built.tracked ? built.links : null })
      .where(eq(enrolmentSteps.id, step.id));
    return { step: { ...step, messageId, tracked: built.tracked }, enrolment, mailbox, day, raw: built.raw, text: textOf(), subject, messageId, first, def, zone };
  });
}

/** Found, not there, or it could not be asked. */
async function lookInSent(provider: MailboxProvider, messageId: string): Promise<SentMessage | "absent" | "unknown"> {
  try {
    return (await provider.findSent(messageId)) ?? "absent";
  } catch {
    return "unknown";
  }
}

export async function sendStep(db: Db, stepRowId: string, deps: SendDeps = {}): Promise<SendOutcome> {
  const now = deps.now ?? new Date();
  const fennec = await (deps.fennec ?? readBeforeSend)(db);
  if (!fennec.go) return { outcome: "waits", why: fennec.reason };
  // Support is talking to them, or a linked Culpeo did not say: the email waits.
  const talking = await supportHolds(db, stepRowId, now, deps.support);
  if (talking) return { outcome: "waits", why: talking };
  const c = await claim(db, stepRowId, now);
  if (!("raw" in c)) return c;
  const provider = (deps.provider ?? providerFor)(c.mailbox);
  if (!provider) {
    await backToDue(db, c, new Date(now.getTime() + 15 * 60_000), ENGINE_WORDS.noDoor);
    return { outcome: "waits", why: ENGINE_WORDS.noDoor };
  }
  const settling = c.step.state === "in_doubt" || c.step.state === "claimed";
  if (settling && c.step.attempt > 0) {
    // A step a provider may have: look in Sent before anything.
    const found = await lookInSent(provider, c.messageId);
    if (found === "unknown") {
      if (c.step.state === "claimed") await markInDoubt(db, c, now);
      else await db.update(enrolmentSteps).set({ claimedUntil: new Date(now.getTime() + 60_000) }).where(eq(enrolmentSteps.id, c.step.id));
      return { outcome: "in_doubt" };
    }
    if (found !== "absent") {
      await markSent(db, c, found, now);
      return { outcome: "sent", providerId: found.providerId };
    }
    // Not there, and the mailbox answered: it never went. A stopped person is never sent to; else again, same id.
    if (c.enrolment.state !== "active") {
      await db.transaction(async (tx) => {
        await tx.update(enrolmentSteps).set({ state: "withdrawn", claimedUntil: null, skipReason: c.enrolment.stopReason }).where(eq(enrolmentSteps.id, c.step.id));
        await giveBack(tx, c.mailbox.id, c.day);
      });
      return { outcome: "stopped", why: ENGINE_WORDS.stoppedMeanwhile };
    }
    // The person's own no, put on the list while it was in doubt: it never goes now.
    const listed = await db.transaction(async (tx) => {
      const [onList] = await tx.select({ email: suppressions.normalizedEmail }).from(suppressions).where(and(eq(suppressions.normalizedEmail, c.enrolment.address!), isNull(suppressions.removedAt))).limit(1);
      if (!onList) return false;
      await tx.update(enrolmentSteps).set({ state: "withdrawn", claimedUntil: null, skipReason: ENGINE_WORDS.onDoNotMail }).where(eq(enrolmentSteps.id, c.step.id));
      await giveBack(tx, c.mailbox.id, c.day);
      await stopFor(tx, { enrolmentId: c.enrolment.id }, "suppressed", { userId: null, via: "system" }, { at: now });
      return true;
    });
    if (listed) return { outcome: "stopped", why: ENGINE_WORDS.onDoNotMail };
    await db.update(enrolmentSteps).set({ state: "claimed", claimedUntil: new Date(now.getTime() + CLAIM_MS), attempt: c.step.attempt + 1 }).where(eq(enrolmentSteps.id, c.step.id));
  }
  return handOver(db, provider, c, now);
}

async function handOver(db: Db, provider: MailboxProvider, c: Claimed, now: Date): Promise<SendOutcome> {
  try {
    const sent = await provider.send(c.raw, { messageId: c.messageId, threadId: c.first ? null : (c.enrolment.thread?.provider_thread ?? null) });
    await markSent(db, c, sent, now);
    return { outcome: "sent", providerId: sent.providerId };
  } catch (err) {
    if (!(err instanceof OutreachMailError) || err.failure === "unclear") {
      const found = await lookInSent(provider, c.messageId);
      if (found !== "absent" && found !== "unknown") {
        await markSent(db, c, found, now);
        return { outcome: "sent", providerId: found.providerId };
      }
      await markInDoubt(db, c, now);
      return { outcome: "in_doubt" };
    }
    switch (err.failure) {
      case "recipient":
        await db.transaction(async (tx) => {
          await tx.update(enrolmentSteps).set({ state: "failed", claimedUntil: null, skipReason: ENGINE_WORDS.bounced }).where(eq(enrolmentSteps.id, c.step.id));
          await tx.execute(sql`UPDATE outreach_mailbox_days SET bounced = bounced + 1 WHERE mailbox_id = ${c.mailbox.id} AND day = ${c.day}`);
          await stopFor(tx, { enrolmentId: c.enrolment.id }, "bounced", { userId: null, via: "system" }, { at: now });
          await suppressAddresses(tx, [{ normalizedEmail: c.enrolment.address!, reason: "bounced", source: "outreach" }]);
        });
        return { outcome: "stopped", why: ENGINE_WORDS.bounced };
      case "blocked":
      case "login":
      case "setup":
        await db.transaction(async (tx) => {
          await tx.update(enrolmentSteps).set({ state: "due", claimedUntil: null, skipReason: ENGINE_WORDS.mailboxPaused }).where(eq(enrolmentSteps.id, c.step.id));
          await giveBack(tx, c.mailbox.id, c.day);
          if (err.failure === "blocked") await tx.execute(sql`UPDATE outreach_mailbox_days SET blocked = blocked + 1 WHERE mailbox_id = ${c.mailbox.id} AND day = ${c.day}`);
          await pauseMailbox(tx, c.mailbox.id, err.failure === "blocked" ? "blocked" : "connection", now);
        });
        return { outcome: "waits", why: ENGINE_WORDS.mailboxPaused };
      case "rate":
        await backToDue(db, c, new Date(now.getTime() + 15 * 60_000), ENGINE_WORDS.rate);
        return { outcome: "waits", why: ENGINE_WORDS.rate };
      default:
        await backToDue(db, c, new Date(now.getTime() + 60_000), ENGINE_WORDS.unreachable);
        return { outcome: "waits", why: ENGINE_WORDS.unreachable };
    }
  }
}
