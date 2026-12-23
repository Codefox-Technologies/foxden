import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { env } from "@/lib/config/env";
import { runCapeSync } from "@/lib/outbound/engine/cape";
import { moveOn } from "@/lib/outbound/engine/advance";
import { runWhatsAppPass } from "@/lib/outbound/engine/whatsapp";
import { addBusinessDays } from "@/lib/outbound/engine/window";
import { holdPracticeForSeed, writePracticeCapeCallers, writePracticeCapePeople, type PracticeCall } from "@/lib/outbound/practice-cape";
import { writePracticeCulpeoPeople, writePracticeTemplates, type PracticeCulpeoPerson } from "@/lib/outbound/practice-culpeo";
import { and, desc, eq, inArray, isNotNull, isNull, like, sql } from "drizzle-orm";
import type { User } from "@/lib/auth/session";
import { suppressAddresses } from "@/lib/audience/suppressions";
import { channelPermissions, contacts, contactScores, enrolments, enrolmentSteps, outreachDomains, outreachEvents, outreachMailboxDays, outreachMailboxes, outreachMessages, prospectReasons, prospects, sequences, users } from "@/lib/db/schema";
import type { EnrolmentStopReason } from "@/lib/db/schema/outbound";
import { newId } from "@/lib/ids";
import { checkAddress } from "@/lib/outbound/address-check";
import { recordAgreement, withdrawAgreement } from "@/lib/outbound/agreements";
import { rampSettings } from "@/lib/outbound/allowance";
import { addOutreachDomain } from "@/lib/outbound/domains";
import { enrolmentNow, pauseEnrolment, removeFromSequence } from "@/lib/outbound/enrol";
import { pauseMailboxesFor } from "@/lib/outbound/mailboxes";
import { markProspect } from "@/lib/outbound/prospects";
import { capFor } from "@/lib/outbound/ramp";
import { addReason } from "@/lib/outbound/reasons";
import { DEFAULT_RULE_VERSION_ID } from "@/lib/outbound/rules/default";
import { applyPreset, changeRule, getRule, ruleVersions } from "@/lib/outbound/rules/store";
import { ENGINE_WORDS } from "@/lib/outbound/words";
import { archiveSequence, pauseSequence, publishSequence, startSequence } from "@/lib/outbound/release";
import { createSequence, sequenceWithVersions, updateSequence, workingVersion } from "@/lib/outbound/sequences";
import type { SeedCtx } from "./ctx";
import { storyContacts } from "./story-people";

/**
 * In one stable order: by address, never a run's random ids. Anyone a story names is left out, since
 * some here bounce, opt out or are stopped.
 */
const outreachPeople = async (ctx: SeedCtx) => ({
  order: sql`md5(${contacts.normalizedEmail})`,
  notStory: sql`${contacts.id} NOT IN ${[...(await storyContacts(ctx.db)), ""]}`,
});

/** Run after every other area's part. Idempotent by name. */
export async function seedOutbound(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, agent } = ctx;
  const tom =
    (await db.select().from(users).where(eq(users.email, "tom@larkmoor-supply.example")).limit(1))[0] ??
    (await db.insert(users).values({ id: newId("usr"), email: "tom@larkmoor-supply.example", name: "Tom Becker", role: "member" }).returning())[0]!;
  const domain =
    (await db.select().from(outreachDomains).where(and(eq(outreachDomains.domain, "larkmoor-mail.example"), isNull(outreachDomains.removedAt))).limit(1))[0] ??
    (await db.insert(outreachDomains).values({ id: newId("odm"), domain: "larkmoor-mail.example", organisation: "larkmoor-mail.example", status: "passing", checkedAt: ctx.now, createdBy: tamsin.id }).returning())[0]!;
  const mailbox = async (address: string, ownerId: string, signature: string) => {
    const [had] = await db.select().from(outreachMailboxes).where(and(eq(outreachMailboxes.address, address), isNull(outreachMailboxes.removedAt))).limit(1);
    if (had) return had;
    const [made] = await db
      .insert(outreachMailboxes)
      .values({ id: newId("obx"), domainId: domain!.id, address, ownerId, provider: "practice", state: "active", signature, rampStartedOn: new Date(ctx.now.getTime() - 9 * 86_400_000).toISOString().slice(0, 10), syncedAt: ctx.now, createdBy: tamsin.id })
      .returning();
    return made!;
  };
  await mailbox("tom@larkmoor-mail.example", tom!.id, "Tom Becker\nSales, Larkmoor Supply Co.\nColumbus, Ohio");
  await mailbox("tamsin@larkmoor-mail.example", tamsin.id, "Tamsin Reed\nMarketing, Larkmoor Supply Co.");

  const named = async (name: string) => (await db.select().from(sequences).where(eq(sequences.name, name)).limit(1))[0] ?? null;
  const ok = <T,>(v: T | { error: string }): T => {
    if (v && typeof v === "object" && "error" in v) throw new Error(`outreach seed: ${(v as { error: string }).error}`);
    return v as T;
  };

  // Its call step waits for Cape; the demo leaves the call out.
  if (!(await named("New site openings"))) {
    const s = ok(await createSequence(db, tom!, { starter: "new_site_openings", timeZone: "America/New_York" }));
    const v = workingVersion((await sequenceWithVersions(db, s.id))!)!;
    const def = structuredClone(v.definition);
    def.steps = def.steps.filter((step) => step.kind !== "call");
    const saved = ok(await updateSequence(db, tom!, s.id, { definition: def }));
    ok(await startSequence(db, tamsin, s.id, { fingerprint: saved.version.fingerprint, via: "screen" }));
  }
  await peopleInNewSiteOpenings(ctx, tom!.id);
  // Three people due today, so Today shows cards to the person the preview signs in as.
  if (!(await named("After the trade show"))) {
    const s = ok(await createSequence(db, tamsin, { starter: "after_event", name: "After the trade show", timeZone: "America/New_York" }));
    const v = workingVersion((await sequenceWithVersions(db, s.id))!)!;
    const def = structuredClone(v.definition);
    const linkedin = def.steps.findIndex((step) => step.kind === "linkedin");
    def.steps.splice(linkedin + 1, 0, { kind: "task", after_days: 0, words: "Post the trade show price sheet to them, with a note in your own hand.", due_within_days: 2 } as never);
    const saved = ok(await updateSequence(db, tamsin, s.id, { definition: def }));
    ok(await startSequence(db, tamsin, s.id, { fingerprint: saved.version.fingerprint, via: "screen" }));
  }
  await peopleDueByHand(ctx);
  await prospectsWithReasons(ctx);
  if (!(await named("After a demo request"))) {
    const s = ok(await createSequence(db, tom!, { starter: "after_demo_request", timeZone: "America/New_York" }));
    const v = workingVersion((await sequenceWithVersions(db, s.id))!)!;
    const def = structuredClone(v.definition);
    def.steps = def.steps.filter((step) => step.kind !== "call");
    ok(await updateSequence(db, tom!, s.id, { definition: def }));
  }
  if (!(await named("Warm follow-up"))) {
    const s = ok(await createSequence(db, agent, { starter: "warm_follow_up", timeZone: "America/New_York" }));
    const v = workingVersion((await sequenceWithVersions(db, s.id))!)!;
    ok(await startSequence(db, agent, s.id, { fingerprint: v.fingerprint, note: "For the Sales-ready journey's last step.", via: "tool" }));
  }
  if (!(await named("Lost deals, six months on"))) {
    const s = ok(await createSequence(db, tamsin, { starter: "lost_deals", timeZone: "America/New_York" }));
    ok(await startSequence(db, tamsin, s.id, { fingerprint: workingVersion((await sequenceWithVersions(db, s.id))!)!.fingerprint, via: "screen" }));
    ok(await pauseSequence(db, tamsin, s.id));
  }
  // Its two people wait at their own step for the first Start, which lets them go on through the same
  // admission as anyone.
  if (!(await named("From Fennec: Trade counter follow-up"))) {
    const s = ok(await createSequence(db, tom!, { starter: "warm_follow_up", name: "From Fennec: Trade counter follow-up", timeZone: "America/New_York" }));
    const v = workingVersion((await sequenceWithVersions(db, s.id))!)!;
    const step = v.definition.steps[0]!;
    const { order, notStory } = await outreachPeople(ctx);
    const handed = await db
      .select({ id: contacts.id, email: contacts.normalizedEmail })
      .from(contacts)
      .where(and(isNull(contacts.archivedAt), isNotNull(contacts.firstName), isNotNull(contacts.company), notStory))
      .orderBy(order)
      .offset(12)
      .limit(2);
    for (const [i, p] of handed.entries()) {
      await db.insert(enrolments).values({ id: newId("enr"), sequenceId: s.id, versionId: v.id, contactId: p.id, state: "waiting", heldBy: "handover", basis: "cold", region: "US", ruleVersionId: DEFAULT_RULE_VERSION_ID, addressKind: "named", subscriber: "corporate", address: p.email, frozen: {}, stepId: step.id, nextAt: new Date(ctx.now.getTime() + (i + 1) * 86_400_000), fennecEnrolmentId: `fenr_seed_${i}`, enteredBy: tom!.id, enteredVia: "handover", createdAt: ctx.now });
    }
  }
  await seedOutreachEverything(ctx, tom as User, domain!.id);
}

async function seedOutreachEverything(ctx: SeedCtx, tom: User, domainId: string): Promise<void> {
  await mailboxesNotWell(ctx, tom, domainId);
  await everyKindOfStep(ctx, tom);
  const people = await freePeople(ctx, 60);
  await springTradeFair(ctx, people.slice(48, 54));
  await inspectionReminders(ctx, people.slice(0, 48));
  await agreementsAndRules(ctx, people.slice(54, 60));
  await prospectsMarked(ctx);
  await mailboxDaysFromMessages(ctx);
}

const OUTREACH_DAY = 86_400_000;
const refusedOr = <T,>(what: string, v: T | { error: string }): T => {
  if (v && typeof v === "object" && "error" in v) throw new Error(`outreach seed, ${what}: ${(v as { error: string }).error}`);
  return v as T;
};

/** Nothing sends from any of them. */
async function mailboxesNotWell(ctx: SeedCtx, tom: User, domainId: string): Promise<void> {
  const { db, tamsin, now } = ctx;
  const failing = "larkmoor-sales.example";
  let [bad] = await db.select().from(outreachDomains).where(and(eq(outreachDomains.domain, failing), isNull(outreachDomains.removedAt))).limit(1);
  if (!bad) {
    // A stand-in, no lookup: MX and SPF still there, the DKIM key gone and no DMARC record.
    const dns = { txt: async (name: string) => (name === failing ? ["v=spf1 include:_spf.google.com ~all"] : []), mx: async () => [{ exchange: "aspmx.l.google.com", priority: 1 }] };
    const added = refusedOr("the failing domain", await addOutreachDomain(db, tamsin, { domain: failing }, { dns, web: async () => null }));
    [bad] = await db.select().from(outreachDomains).where(eq(outreachDomains.id, added.id)).limit(1);
  }
  const box = async (address: string, owner: string, values: Partial<typeof outreachMailboxes.$inferInsert>) => {
    const [had] = await db.select().from(outreachMailboxes).where(and(eq(outreachMailboxes.address, address), isNull(outreachMailboxes.removedAt))).limit(1);
    if (had) return had;
    const [made] = await db.insert(outreachMailboxes).values({ id: newId("obx"), domainId, address, ownerId: owner, provider: "practice", signature: "", createdBy: tamsin.id, ...values }).returning();
    return made!;
  };
  const sales = await box(`tom@${failing}`, tom.id, { domainId: bad!.id, state: "active", signature: "Tom Becker\nSales, Larkmoor Supply Co.", rampStartedOn: new Date(now.getTime() - 30 * OUTREACH_DAY).toISOString().slice(0, 10), syncedAt: now });
  if (sales.state === "active") await db.transaction((tx) => pauseMailboxesFor(tx, { mailboxId: sales.id }, "domain", new Date(now.getTime() - 26 * 3_600_000)));
  await box("hello@larkmoor-mail.example", tamsin.id, { provider: "microsoft", state: "disconnected", pausedReason: "connection", pausedAt: new Date(now.getTime() - 3 * OUTREACH_DAY), syncFailures: 5, syncError: "Microsoft said the sign-in has expired: connect the mailbox again.", syncedAt: new Date(now.getTime() - 3 * OUTREACH_DAY), rampStartedOn: new Date(now.getTime() - 60 * OUTREACH_DAY).toISOString().slice(0, 10), createdAt: new Date(now.getTime() - 60 * OUTREACH_DAY) });
  const [jo] = await db.select().from(users).where(eq(users.email, "jo@larkmoor-supply.example")).limit(1);
  await box("jo@larkmoor-mail.example", jo?.id ?? tamsin.id, { provider: "google", state: "connecting", createdAt: new Date(now.getTime() - 2 * 3_600_000) });
}

/**
 * The demo has no Cape or Culpeo linked, so it stays a draft: the product starts nothing a link it lacks
 * would carry.
 */
async function everyKindOfStep(ctx: SeedCtx, tom: User): Promise<void> {
  const { db } = ctx;
  if ((await db.select({ id: sequences.id }).from(sequences).where(eq(sequences.name, "Cold-store operators")).limit(1)).length) return;
  const s = refusedOr("Cold-store operators", await createSequence(db, tom, { starter: "new_site_openings", name: "Cold-store operators", timeZone: "America/New_York" }));
  const v = workingVersion((await sequenceWithVersions(db, s.id))!)!;
  const def = structuredClone(v.definition);
  const call = def.steps.findIndex((step) => step.kind === "call");
  def.steps.splice(call + 1, 0, { kind: "whatsapp", after_days: 1, template: { name: "site_visit_follow_up", language: "en_US" }, variables: { "1": "{{first_name|there}}", "2": "{{company|your site}}" } } as never);
  def.steps.splice(def.steps.length - 1, 0, { kind: "task", after_days: 1, words: "Send a cold-store load sign sample by post, with a card from Tom.", due_within_days: 3 } as never);
  refusedOr("Cold-store operators' steps", await updateSequence(db, tom, s.id, { definition: def, description: "Cold-store and food warehouse operators opening a new site: every channel we have.", via: "screen" }));
}

/** In outreach's order. */
async function freePeople(ctx: SeedCtx, limit: number, withoutFennecId = false) {
  // A prospect a person decided on is touched; one only found is not, so who is free never moves with a
  // run's random ids.
  const untouched = sql`NOT EXISTS (SELECT 1 FROM enrolments e WHERE e.contact_id = ${contacts.id}) AND NOT EXISTS (SELECT 1 FROM prospects p WHERE p.contact_id = ${contacts.id} AND p.decided_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.normalized_email = ${contacts.normalizedEmail})
    ${withoutFennecId ? sql`AND ${contacts.fennecContactId} IS NULL` : sql``}`;
  const { order, notStory } = await outreachPeople(ctx);
  return ctx.db
    .select({ id: contacts.id, email: contacts.normalizedEmail, firstName: contacts.firstName, company: contacts.company })
    .from(contacts)
    .where(and(isNull(contacts.archivedAt), isNotNull(contacts.firstName), isNotNull(contacts.company), untouched, notStory))
    .orderBy(order)
    .offset(40)
    .limit(limit);
}

type Person = Awaited<ReturnType<typeof freePeople>>[number];

/** The step row, the message out, and opens and clicks where tracked. */
async function sentEmail(ctx: SeedCtx, e: { enrolmentId: string; contactId: string; mailboxId: string; from: string; to: string; stepId: string; at: Date; subject: string; text: string; variant?: "a" | "b"; thread: string; inReplyTo?: string; opened?: Date | null; clicked?: Date | null }): Promise<{ stepRowId: string; messageId: string }> {
  const stepRowId = newId("esr");
  const messageId = `<${stepRowId}@larkmoor-mail.example>`;
  await ctx.db.insert(enrolmentSteps).values({ id: stepRowId, enrolmentId: e.enrolmentId, stepId: e.stepId, kind: "email", state: "sent", variant: e.variant ?? "a", dueAt: e.at, doneAt: e.at, doneVia: "system", messageId, providerId: `seed-${stepRowId}`, text: e.text, tracked: true, openedAt: e.opened ?? null, clickedAt: e.clicked ?? null, createdAt: e.at });
  await ctx.db.insert(outreachMessages).values({ id: newId("oms"), mailboxId: e.mailboxId, enrolmentId: e.enrolmentId, contactId: e.contactId, stepRowId, direction: "out", messageId, inReplyTo: e.inReplyTo ?? null, providerId: `seed-${stepRowId}`, providerThread: e.thread, fromAddress: e.from, toAddress: e.to, subject: e.subject, text: e.text, at: e.at });
  const events: Array<typeof outreachEvents.$inferInsert> = [];
  if (e.opened) events.push({ stepRowId, kind: "open", at: e.opened, client: "Apple Mail" }, { stepRowId, kind: "open", at: new Date(e.opened.getTime() + 5 * 3_600_000), client: "Gmail" });
  if (e.clicked) events.push({ stepRowId, kind: "click", linkIndex: 0, at: e.clicked, client: "Chrome" });
  if (events.length) await ctx.db.insert(outreachEvents).values(events);
  return { stepRowId, messageId };
}

/**
 * Written as the engine leaves it: version 2 retired version 1 nine days ago, so the earlier people go
 * on with the words they were sent and the later ones with the new. Nothing is sent.
 */
async function inspectionReminders(ctx: SeedCtx, people: Person[]): Promise<void> {
  const { db, tamsin, now } = ctx;
  const name = "Racking inspection reminders";
  if ((await db.select({ id: sequences.id }).from(sequences).where(eq(sequences.name, name)).limit(1)).length || people.length < 48) return;
  const [box] = await db.select().from(outreachMailboxes).where(eq(outreachMailboxes.address, "tamsin@larkmoor-mail.example")).limit(1);
  if (!box) return;
  const day = (n: number) => new Date(now.getTime() - n * OUTREACH_DAY);
  const s = refusedOr(name, await createSequence(db, tamsin, { starter: "warm_follow_up", name, timeZone: "America/New_York" }, day(19)));
  const first = workingVersion((await sequenceWithVersions(db, s.id))!)!;
  const d1 = structuredClone(first.definition);
  const [e1, e2] = d1.steps as Array<{ kind: "email"; after_days: number; subject: string | null; body: string }>;
  e1!.subject = "Your racking inspection is due";
  e1!.body = "Hi {{first_name|there}},\n\nA yearly racking inspection is due at {{company|your site}} this winter. We can send an inspector in the week that suits you, and the report comes the same day.\n\nShall I hold a morning for you?\n\n{{sender_first_name}}";
  e2!.after_days = 3;
  e2!.body = "Hi {{first_name|there}},\n\nJust checking this reached you. Reply any time.\n\n{{sender_first_name}}";
  const v1saved = refusedOr("inspection v1", await updateSequence(db, tamsin, s.id, { definition: d1, description: "Customers whose racking is due its yearly inspection.", dailyNew: 3, via: "screen" }, day(19)));
  refusedOr("inspection start", await startSequence(db, tamsin, s.id, { fingerprint: v1saved.version.fingerprint, via: "screen" }, day(19)));
  const d2 = structuredClone(v1saved.version.definition);
  (d2.steps[1] as { body: string }).body = "Hi {{first_name|there}},\n\nInsurers ask for the yearly inspection report after a claim, so it is worth having on file. I have two mornings free next week.\n\n{{sender_first_name}}";
  const v2saved = refusedOr("inspection v2", await updateSequence(db, tamsin, s.id, { definition: d2, via: "screen" }, day(9)));
  refusedOr("inspection publish", await publishSequence(db, tamsin, s.id, { fingerprint: v2saved.version.fingerprint, via: "screen" }, day(9)));
  const v1 = v1saved.version;
  const v2 = (await sequenceWithVersions(db, s.id))!.live!;
  const subject = e1!.subject!;
  const human = ["Thanks Tamsin. Next Tuesday morning works for the inspection, the yard opens at 7.", "We had ours done in the summer by the insurer's man, so not this year.", "I look after the office, not the warehouse: try our site manager, Pat Ruiz.", "Yes please, and can you quote for two new bays while you are here?"];
  const labels = ["interested", "not_now", "wrong_person", "interested"] as const;
  let dueId: string | null = null;
  for (const [k, p] of people.entries()) {
    const entered = new Date(day(18 - Math.floor(k / 3)).getTime() + (k % 3) * 47 * 60_000);
    const version = entered < day(9) ? v1 : v2;
    const [s1, s2] = version.definition.steps;
    const body = (step: typeof s1) => ((step as { body: string }).body ?? "").replace(/\{\{first_name\|there\}\}/g, p.firstName ?? "there").replace(/\{\{company\|your site\}\}/g, p.company ?? "your site").replace(/\{\{sender_first_name\}\}/g, "Tamsin");
    const enrolmentId = newId("enr");
    const thread = `thr-insp-${k}`;
    const roll = (salt: number) => Number.parseInt(createHash("sha256").update(`${p.email}:${salt}`).digest("hex").slice(0, 6), 16) % 100;
    const opened = roll(1) < 62 ? new Date(entered.getTime() + (1 + (roll(2) % 20)) * 3_600_000) : null;
    const clicked = opened && roll(3) < 30 ? new Date(opened.getTime() + 600_000) : null;
    const secondAt = new Date(entered.getTime() + 3 * OUTREACH_DAY);
    const outcome = k === 7 ? "bounced" : k === 19 ? "blocked" : k === 11 ? "company_replied" : k === 23 ? "in_deal" : k === 31 ? "suppressed" : k === 35 ? "opted_out" : k % 12 === 0 ? "replied" : null;
    await db.insert(enrolments).values({ id: enrolmentId, sequenceId: s.id, versionId: version.id, contactId: p.id, mailboxId: box.id, state: "active", basis: "customer", region: "US", ruleVersionId: DEFAULT_RULE_VERSION_ID, addressKind: "named", subscriber: "corporate", address: p.email, frozen: { sender_name: "Tamsin Reed", signature: box.signature ?? "Tamsin Reed", reason: "Racking installed over a year ago" }, stepId: s1!.id, thread: { message_id: `<${thread}@larkmoor-mail.example>`, provider_thread: thread, subject }, enteredBy: tamsin.id, enteredVia: "screen", releasedBy: tamsin.id, releasedAt: entered, createdAt: entered });
    const sent1 = await sentEmail(ctx, { enrolmentId, contactId: p.id, mailboxId: box.id, from: box.address, to: p.email, stepId: s1!.id, at: entered, subject, text: body(s1), thread, opened, clicked });
    const inMsg = (kind: "reply" | "auto_reply" | "bounce_soft" | "bounce_hard" | "blocked" | "stop_request", text: string, at: Date, extra: Partial<typeof outreachMessages.$inferInsert> = {}) =>
      db.insert(outreachMessages).values({ id: newId("oms"), mailboxId: box.id, enrolmentId, contactId: p.id, stepRowId: sent1.stepRowId, direction: "in", kind, inReplyTo: sent1.messageId, providerId: `seed-in-${kind}-${k}`, providerThread: thread, fromAddress: kind.startsWith("bounce") || kind === "blocked" ? "mailer-daemon@larkmoor-mail.example" : p.email, toAddress: box.address, subject: kind.startsWith("bounce") || kind === "blocked" ? `Undeliverable: ${subject}` : `Re: ${subject}`, text, status: "done", at, ...extra }).returning({ id: outreachMessages.id });
    const stop = async (reason: EnrolmentStopReason, at: Date, words?: string) => {
      await db.update(enrolments).set({ state: "stopped", stopReason: reason, stoppedAt: at, stoppedVia: "system", stepId: null, nextAt: null, ...(words ? { stopWords: words } : {}) }).where(eq(enrolments.id, enrolmentId));
      if (secondAt > at) await db.insert(enrolmentSteps).values({ id: newId("esr"), enrolmentId, stepId: s2!.id, kind: "email", state: "withdrawn", dueAt: secondAt, skipReason: reason, createdAt: at });
    };
    if (k % 12 === 3) await inMsg("auto_reply", "Thank you for your email. This inbox is checked on weekdays; we will answer within two working days.", new Date(entered.getTime() + 60_000));
    if (k % 12 === 5) await inMsg("bounce_soft", `452 4.2.2 <${p.email}>: the mailbox is full. The message will not be retried.`, new Date(entered.getTime() + 120_000));
    if (outcome === "bounced") {
      await db.update(enrolmentSteps).set({ state: "failed", skipReason: ENGINE_WORDS.bounced }).where(eq(enrolmentSteps.id, sent1.stepRowId));
      await inMsg("bounce_hard", `550 5.1.1 <${p.email}>: the address does not exist.`, new Date(entered.getTime() + 90_000));
      await stop("bounced", new Date(entered.getTime() + 90_000));
      continue;
    }
    if (outcome === "blocked") {
      await db.update(enrolmentSteps).set({ state: "failed", skipReason: "Their mail service refused it as unwanted mail (5.7.1): the mailbox is paused if it happens again." }).where(eq(enrolmentSteps.id, sent1.stepRowId));
      await inMsg("blocked", "550 5.7.1 Message rejected: the sending address is on a block list.", new Date(entered.getTime() + 60_000));
      await stop("bounced", new Date(entered.getTime() + 60_000), "Refused as unwanted mail by their mail service");
      continue;
    }
    if (outcome === "replied") {
      const i = (k / 12) % 4;
      const at = new Date(entered.getTime() + (5 + i) * 3_600_000);
      const open = at > day(2);
      await inMsg("reply", human[i]!, at, { messageId: `<seed-insp-reply-${k}@${p.email.split("@")[1]}>`, label: labels[i], labelledBy: "studio", assignedTo: tamsin.id, status: open ? "open" : "done", ...(open ? {} : { handledBy: tamsin.id, handledAt: new Date(at.getTime() + 3_600_000) }) });
      if (!open && labels[i] === "interested") {
        // A conversation, outside the daily room.
        const answer = i === 0 ? `Hi ${p.firstName},\n\nTuesday at 8 is booked, the inspector is Sam Ortiz. He will call from the gate.\n\nTamsin` : `Hi ${p.firstName},\n\nOf course: Sam will measure up for the two bays on the day and I will send the quote that afternoon.\n\nTamsin`;
        await db.insert(outreachMessages).values({ id: newId("oms"), mailboxId: box.id, enrolmentId, contactId: p.id, direction: "out", kind: "member_reply", inReplyTo: `<seed-insp-reply-${k}@${p.email.split("@")[1]}>`, providerId: `seed-member-${k}`, providerThread: thread, fromAddress: box.address, toAddress: p.email, subject: `Re: ${subject}`, text: answer, handledBy: tamsin.id, at: new Date(at.getTime() + 50 * 60_000) });
      }
      await stop("replied", at);
      continue;
    }
    if (outcome === "company_replied") {
      await stop("company_replied", new Date(entered.getTime() + 26 * 3_600_000), "A colleague at the same company replied");
      continue;
    }
    if (outcome === "in_deal") {
      await stop("in_deal", new Date(entered.getTime() + 2 * OUTREACH_DAY), "A deal was opened for them in Fennec");
      continue;
    }
    if (outcome === "suppressed") {
      await stop("suppressed", new Date(entered.getTime() + 2 * OUTREACH_DAY));
      await suppressAddresses(db, [{ normalizedEmail: p.email, reason: "manual", source: "member", note: "Asked on the phone to hear nothing more", by: tamsin.id }]);
      continue;
    }
    if (outcome === "opted_out") {
      await stop("opted_out", new Date(entered.getTime() + 30 * 3_600_000), "Pressed the stop link in the email");
      continue;
    }
    // The second email went 3 days later, or is due now, or is still to come.
    if (secondAt <= new Date(now.getTime() - 3_600_000)) {
      await sentEmail(ctx, { enrolmentId, contactId: p.id, mailboxId: box.id, from: box.address, to: p.email, stepId: s2!.id, at: secondAt, subject: `Re: ${subject}`, text: body(s2), thread, inReplyTo: sent1.messageId, opened: roll(4) < 40 ? new Date(secondAt.getTime() + 2 * 3_600_000) : null });
      await db.update(enrolments).set({ state: "finished", stepId: null, nextAt: null }).where(eq(enrolments.id, enrolmentId));
    } else if (k === 45) {
      dueId = enrolmentId;
      await db.insert(enrolmentSteps).values({ id: newId("esr"), enrolmentId, stepId: s2!.id, kind: "email", state: "due", dueAt: new Date(now.getTime() - 10 * 60_000), createdAt: now });
      await db.update(enrolments).set({ stepId: s2!.id, nextAt: new Date(now.getTime() - 10 * 60_000) }).where(eq(enrolments.id, enrolmentId));
    } else {
      await db.update(enrolments).set({ stepId: s2!.id, nextAt: secondAt }).where(eq(enrolments.id, enrolmentId));
    }
  }
  // As a release leaves them, against the version each person is on.
  for (const row of await db.select().from(enrolments).where(and(eq(enrolments.sequenceId, s.id), inArray(enrolments.state, ["active", "paused"])))) {
    const seen = await enrolmentNow(db, row, row.versionId === v1.id ? v1.fingerprint : v2.fingerprint);
    await db.update(enrolments).set({ frozen: seen.frozen, print: seen.print, releasedPrint: seen.print }).where(eq(enrolments.id, row.id));
  }
  // Through the screens' own functions: one paused, one taken out.
  const going = await db.select({ id: enrolments.id }).from(enrolments).where(and(eq(enrolments.sequenceId, s.id), eq(enrolments.state, "active"))).orderBy(desc(enrolments.createdAt)).limit(3);
  const [toPause, toRemove] = going.filter((g) => g.id !== dueId);
  if (toPause) refusedOr("pause one", await pauseEnrolment(db, tamsin, toPause.id, day(0.5)));
  if (toRemove) refusedOr("take one out", await removeFromSequence(db, tamsin, toRemove.id, "screen", day(0.4)));
}

async function springTradeFair(ctx: SeedCtx, people: Person[]): Promise<void> {
  const { db, tamsin, now } = ctx;
  const name = "Spring trade fair 2026";
  if ((await db.select({ id: sequences.id }).from(sequences).where(eq(sequences.name, name)).limit(1)).length || people.length < 6) return;
  const [box] = await db.select().from(outreachMailboxes).where(eq(outreachMailboxes.address, "tamsin@larkmoor-mail.example")).limit(1);
  if (!box) return;
  const day = (n: number) => new Date(now.getTime() - n * OUTREACH_DAY);
  const s = refusedOr(name, await createSequence(db, tamsin, { starter: "after_event", name, timeZone: "America/New_York" }, day(41)));
  const v = workingVersion((await sequenceWithVersions(db, s.id))!)!;
  refusedOr("spring start", await startSequence(db, tamsin, s.id, { fingerprint: v.fingerprint, via: "screen" }, day(41)));
  const [first, linkedin, last] = v.definition.steps;
  const subject = "Good to meet you";
  for (const [k, p] of people.entries()) {
    const at = new Date(day(40).getTime() + k * 23 * 60_000);
    const enrolmentId = newId("enr");
    const thread = `thr-spring-${k}`;
    await db.insert(enrolments).values({ id: enrolmentId, sequenceId: s.id, versionId: v.id, contactId: p.id, mailboxId: box.id, state: "finished", basis: "cold", region: "US", ruleVersionId: DEFAULT_RULE_VERSION_ID, addressKind: "named", subscriber: "corporate", address: p.email, frozen: { sender_name: "Tamsin Reed", signature: box.signature ?? "Tamsin Reed", reason: "Met Tamsin at the spring trade fair" }, thread: { message_id: `<${thread}@larkmoor-mail.example>`, provider_thread: thread, subject }, enteredBy: tamsin.id, enteredVia: "screen", releasedBy: tamsin.id, releasedAt: at, createdAt: at });
    const sent = await sentEmail(ctx, { enrolmentId, contactId: p.id, mailboxId: box.id, from: box.address, to: p.email, stepId: first!.id, at, subject, text: `Hi ${p.firstName},\n\nGood to meet you at the spring fair, and thanks for the time.`, thread, opened: k % 2 === 0 ? new Date(at.getTime() + 3 * 3_600_000) : null });
    const linkedAt = new Date(at.getTime() + 1.2 * OUTREACH_DAY);
    await db.insert(enrolmentSteps).values({ id: newId("esr"), enrolmentId, stepId: linkedin!.id, kind: "linkedin", state: "done", dueAt: new Date(at.getTime() + OUTREACH_DAY), doneAt: linkedAt, doneVia: "screen", doneBy: tamsin.id, createdAt: at });
    if (k === 2) {
      await db.insert(outreachMessages).values({ id: newId("oms"), mailboxId: box.id, enrolmentId, contactId: p.id, stepRowId: sent.stepRowId, direction: "in", kind: "reply", inReplyTo: sent.messageId, messageId: `<seed-spring-reply@${p.email.split("@")[1]}>`, providerId: "seed-spring-reply", providerThread: thread, fromAddress: p.email, toAddress: box.address, subject: `Re: ${subject}`, text: "Good to meet you too. Send me the price sheet for drive-in racking when you have it.", label: "interested", labelledBy: "studio", assignedTo: tamsin.id, status: "done", handledBy: tamsin.id, handledAt: new Date(linkedAt.getTime() + 3_600_000), at: linkedAt });
      await db.update(enrolments).set({ state: "stopped", stopReason: "replied", stoppedAt: linkedAt, stoppedVia: "system" }).where(eq(enrolments.id, enrolmentId));
      await db.insert(enrolmentSteps).values({ id: newId("esr"), enrolmentId, stepId: last!.id, kind: "email", state: "withdrawn", dueAt: new Date(at.getTime() + 5 * OUTREACH_DAY), skipReason: "replied", createdAt: linkedAt });
      continue;
    }
    await sentEmail(ctx, { enrolmentId, contactId: p.id, mailboxId: box.id, from: box.address, to: p.email, stepId: last!.id, at: new Date(at.getTime() + 5 * OUTREACH_DAY), subject: `Re: ${subject}`, text: `Hi ${p.firstName},\n\nA short follow-up in case my last note got buried.`, thread, inReplyTo: sent.messageId });
  }
  refusedOr("spring archive", await archiveSequence(db, tamsin, s.id, day(30)));
}

async function agreementsAndRules(ctx: SeedCtx, people: Person[]): Promise<void> {
  const { db, tamsin, now } = ctx;
  if (!(await db.select({ id: channelPermissions.id }).from(channelPermissions).limit(1)).length) {
    for (const [i, p] of people.slice(0, 4).entries()) {
      refusedOr("agreement", await recordAgreement(db, tamsin, "screen", { contactId: p.id, channel: "whatsapp", said: i % 2 ? "Ticked: Larkmoor may message me on WhatsApp about my orders and site visits" : "Said at the trade counter: happy to get WhatsApp messages about deliveries" }));
    }
    if (people[3]) await withdrawAgreement(db, { userId: tamsin.id, via: "screen" }, { contactId: people[3].id, channel: "whatsapp", source: "person", at: new Date(now.getTime() - OUTREACH_DAY) });
  }
  if (!(await getRule(db, "CA"))) refusedOr("Canada's preset", await applyPreset(db, tamsin, "CA", "screen"));
  const ca = await getRule(db, "CA");
  if (ca && (await ruleVersions(db, "CA")).length === 1) {
    refusedOr("Canada's rule", await changeRule(db, tamsin, "CA", { ...ca.rule, opt_out_days: 2 }, "screen", "We take a Canadian off within two days of a stop, not the ten the law allows."));
  }
  const [box] = await db.select().from(outreachMailboxes).where(eq(outreachMailboxes.address, "tom@larkmoor-mail.example")).limit(1);
  if (box && !(await db.select({ id: outreachMessages.id }).from(outreachMessages).where(eq(outreachMessages.kind, "unmatched")).limit(1)).length) {
    await db.insert(outreachMessages).values({ id: newId("oms"), mailboxId: box.id, direction: "in", kind: "unmatched", providerId: "seed-unmatched-1", providerThread: "thr-unmatched-1", fromAddress: "purchasing@harrowgate-foods.example", toAddress: box.address, subject: "Racking for our Dayton site", text: "Hello, a colleague passed on your address. We need about 120 pallet positions at our Dayton site by March. Can someone call me? Rita Mendez, Harrowgate Foods.", status: "open", at: new Date(now.getTime() - 5 * 3_600_000) });
  }
}

async function prospectsMarked(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  if ((await db.select({ id: prospects.id }).from(prospects).where(isNotNull(prospects.decidedAt)).limit(1)).length) return;
  const people = await freePeople(ctx, 4);
  const states = ["ready", "ready", "not_a_fit", "left_alone"] as const;
  for (const [i, p] of people.entries()) refusedOr("a prospect", await markProspect(db, tamsin, "screen", p.id, states[i]!));
}

/** From the messages the parts above wrote. */
async function mailboxDaysFromMessages(ctx: SeedCtx): Promise<void> {
  const { db, now } = ctx;
  const settings = await rampSettings(db);
  const [tamsinBox] = await db.select().from(outreachMailboxes).where(eq(outreachMailboxes.address, "tamsin@larkmoor-mail.example")).limit(1);
  if (!tamsinBox) return;
  // Her mailbox first sent 41 days ago, so its warm-up started then.
  const started = new Date(now.getTime() - 41 * OUTREACH_DAY).toISOString().slice(0, 10);
  if (!tamsinBox.rampStartedOn || tamsinBox.rampStartedOn > started) await db.update(outreachMailboxes).set({ rampStartedOn: started }).where(eq(outreachMailboxes.id, tamsinBox.id));
  const rows = (await db.execute(sql`SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
      count(*) FILTER (WHERE direction = 'out' AND kind IS NULL)::int AS sent,
      count(*) FILTER (WHERE direction = 'out' AND kind = 'member_reply')::int AS conversation,
      count(*) FILTER (WHERE direction = 'in' AND kind = 'bounce_hard')::int AS bounced,
      count(*) FILTER (WHERE direction = 'in' AND kind = 'blocked')::int AS blocked,
      count(*) FILTER (WHERE direction = 'in' AND kind IN ('reply', 'stop_request'))::int AS replied
    FROM outreach_messages WHERE mailbox_id = ${tamsinBox.id} GROUP BY 1`)) as unknown as Array<{ day: string; sent: number; conversation: number; bounced: number; blocked: number; replied: number }>;
  for (const r of rows) {
    const cap = capFor(settings, { ceiling: tamsinBox.ceiling, startedOn: started, weeksBack: tamsinBox.rampWeeksBack }, r.day);
    await db
      .insert(outreachMailboxDays)
      .values({ mailboxId: tamsinBox.id, day: r.day, cap, sent: r.sent, conversation: r.conversation, bounced: r.bounced, blocked: r.blocked, replied: r.replied })
      .onConflictDoUpdate({ target: [outreachMailboxDays.mailboxId, outreachMailboxDays.day], set: { cap, sent: r.sent, conversation: r.conversation, bounced: r.bounced, blocked: r.blocked, replied: r.replied } });
  }
}

/** Written as the engine would have left it: nothing is sent, the rows say what went. */
async function peopleInNewSiteOpenings(ctx: SeedCtx, tomId: string): Promise<void> {
  const { db, now } = ctx;
  const [seq] = await db.select().from(sequences).where(eq(sequences.name, "New site openings")).limit(1);
  if (!seq) return;
  const [has] = await db.select({ id: enrolments.id }).from(enrolments).where(eq(enrolments.sequenceId, seq.id)).limit(1);
  if (has) return;
  const live = (await sequenceWithVersions(db, seq.id))?.live;
  const [box] = await db.select().from(outreachMailboxes).where(eq(outreachMailboxes.address, "tom@larkmoor-mail.example")).limit(1);
  if (!live || !box) return;
  const steps = live.definition.steps;
  const first = steps.find((s) => s.kind === "email");
  const next = steps[steps.indexOf(first!) + 1];
  if (!first || !next) return;
  const { order, notStory } = await outreachPeople(ctx);
  const people = await db
    .select({ id: contacts.id, email: contacts.normalizedEmail, firstName: contacts.firstName, company: contacts.company })
    .from(contacts)
    .where(and(isNull(contacts.archivedAt), isNotNull(contacts.firstName), isNotNull(contacts.company), notStory))
    .orderBy(order)
    .limit(12);
  const sentAt = new Date(now.getTime() - 3 * 86_400_000);
  const subject = "New site in your area";
  for (const [i, p] of people.entries()) {
    const enrolmentId = newId("enr");
    const stepRowId = newId("esr");
    const messageId = `<${stepRowId}@larkmoor-mail.example>`;
    // 0 and 1 replied, 2 booked, 3 to 5 go on in two days, 6 is out of the office, 7 asked to be left alone,
    // 8 bounced, 9's first email is in doubt, and 10 and 11 wait for tomorrow's room at the daily limit.
    if (i >= 10) {
      await db.insert(enrolments).values({ id: enrolmentId, sequenceId: seq.id, versionId: live.id, contactId: p.id, mailboxId: box.id, state: "waiting", heldBy: "daily_limit", basis: "cold", region: "US", ruleVersionId: DEFAULT_RULE_VERSION_ID, addressKind: "named", subscriber: "corporate", address: p.email, frozen: { sender_name: "Tom Becker", signature: box.signature ?? "Tom Becker", reason: `Saw that ${p.company} is opening a new site this spring` }, stepId: first.id, enteredBy: tomId, enteredVia: "rule", createdAt: now });
      continue;
    }
    const stop = i === 0 || i === 1 ? "replied" : i === 2 ? "booked" : i === 7 ? "opted_out" : i === 8 ? "bounced" : null;
    const inDoubt = i === 9;
    await db.insert(enrolments).values({
      id: enrolmentId,
      sequenceId: seq.id,
      versionId: live.id,
      contactId: p.id,
      mailboxId: box.id,
      state: stop ? "stopped" : i === 6 ? "paused" : "active",
      ...(i === 6 ? { pausedUntil: new Date(now.getTime() + 5 * 86_400_000) } : {}),
      basis: "cold",
      region: "US",
      ruleVersionId: DEFAULT_RULE_VERSION_ID,
      addressKind: "named",
      subscriber: "corporate",
      address: p.email,
      frozen: { sender_name: "Tom Becker", signature: box.signature ?? "Tom Becker", reason: `Saw that ${p.company} is opening a new site this spring`, variants: { [first.id]: i % 2 === 0 ? "a" : "b" } },
      stepId: stop ? null : inDoubt ? first.id : next.id,
      nextAt: stop || inDoubt ? null : new Date(now.getTime() + 2 * 86_400_000),
      thread: { message_id: messageId, provider_thread: `thr-${i}`, subject },
      enteredBy: tomId,
      enteredVia: "screen",
      releasedBy: tomId,
      releasedAt: sentAt,
      ...(stop ? { stopReason: stop, stoppedAt: new Date(sentAt.getTime() + 86_400_000), stoppedVia: "system" as const } : {}),
      createdAt: sentAt,
    });
    if (inDoubt) {
      // The engine looks in Sent for 23 hours before it decides. Its next look is due a minute after the doubt
      // began, as the engine leaves it, so the tick settles it.
      const inDoubtAt = new Date(now.getTime() - 2 * 3_600_000);
      await db.insert(enrolmentSteps).values({ id: stepRowId, enrolmentId, stepId: first.id, kind: "email", state: "in_doubt", variant: "a", dueAt: sentAt, inDoubtAt, claimedUntil: new Date(inDoubtAt.getTime() + 60_000), messageId, attempt: 1 });
      continue;
    }
    await db.insert(enrolmentSteps).values({ id: stepRowId, enrolmentId, stepId: first.id, kind: "email", state: "sent", variant: i % 2 === 0 ? "a" : "b", dueAt: sentAt, doneAt: sentAt, doneVia: "system", messageId, providerId: `seed-${i}`, text: `Hi ${p.firstName},\n\nWe opened a new site near ${p.company}.` });
    const back = (kind: "out_of_office" | "stop_request" | "bounce_hard", from: string, text: string, extra: { unverified?: boolean; hours?: number } = {}) =>
      db.insert(outreachMessages).values({ id: newId("oms"), mailboxId: box.id, enrolmentId, contactId: p.id, stepRowId, direction: "in", kind, inReplyTo: messageId, providerId: `seed-${kind}-${i}`, fromAddress: from, toAddress: box.address, subject: kind === "bounce_hard" ? "Undeliverable: New site in your area" : `Re: ${subject}`, text, status: kind === "stop_request" ? "open" : "done", unverified: extra.unverified ?? false, at: new Date(sentAt.getTime() + (extra.hours ?? 1) * 3_600_000) });
    if (i === 6) await back("out_of_office", p.email, `I am out of the office until ${new Date(now.getTime() + 5 * 86_400_000).toDateString()}, with limited access to email.`);
    // A stop request whose sender was not authenticated, as the engine leaves one: the person's own sequence
    // stopped, and nothing went on Do not mail until a person confirms it in the Inbox.
    if (i === 7) await back("stop_request", p.email, "Please take me off your list.", { unverified: true, hours: 22 });
    if (i === 8) await back("bounce_hard", "mailer-daemon@larkmoor-mail.example", `550 5.1.1 <${p.email}>: the address does not exist.`);
    await db.insert(outreachMessages).values({ id: newId("oms"), mailboxId: box.id, enrolmentId, contactId: p.id, stepRowId, direction: "out", messageId, providerId: `seed-${i}`, providerThread: `thr-${i}`, fromAddress: box.address, toAddress: p.email, subject, text: `Hi ${p.firstName},\n\nWe opened a new site near ${p.company}.`, at: sentAt });
    if (stop === "replied") {
      await db.insert(outreachMessages).values({
        id: newId("oms"),
        mailboxId: box.id,
        enrolmentId,
        contactId: p.id,
        stepRowId,
        direction: "in",
        kind: "reply",
        messageId: `<seed-reply-${i}@${p.email.split("@")[1]}>`,
        inReplyTo: messageId,
        providerId: `seed-reply-${i}`,
        providerThread: `thr-${i}`,
        fromAddress: p.email,
        toAddress: box.address,
        subject: `Re: ${subject}`,
        // First in the Inbox's outreach queue (oldest first), so its drawer is the first one opened.
        text:
          i === 0
            ? "Thanks Tom. We are adding a second cold store next quarter, about 40 bays.\n\nDo you fit narrow-aisle racking that is rated for the cold, and what would a site survey cost us? We could do a morning in the week of the 14th."
            : "Not this year, but try me in the spring.",
        label: i === 0 ? "interested" : "not_now",
        labelledBy: "studio",
        assignedTo: tomId,
        status: "open",
        at: new Date(sentAt.getTime() + (i === 0 ? 20 : 26) * 3_600_000),
      });
    }
  }
  await db.insert(outreachMailboxDays).values({ mailboxId: box.id, day: sentAt.toISOString().slice(0, 10), cap: 15, sent: Math.min(people.length, 9), replied: 2 }).onConflictDoNothing();
  // As a release leaves them: the two at the daily limit start on tomorrow's room, and nobody's next claim
  // holds them as a rule change.
  for (const row of await db.select().from(enrolments).where(and(eq(enrolments.sequenceId, seq.id), inArray(enrolments.state, ["waiting", "active", "paused"])))) {
    const seen = await enrolmentNow(db, row, live.fingerprint);
    await db.update(enrolments).set({ frozen: seen.frozen, print: seen.print, ...(row.state === "waiting" ? {} : { releasedPrint: seen.print }) }).where(eq(enrolments.id, row.id));
  }
}

/** In outreach's order; each part takes its own slice. */
const demoPeople = async (ctx: SeedCtx, offset: number, limit: number) => {
  const { order, notStory } = await outreachPeople(ctx);
  return ctx.db
    .select({ id: contacts.id, email: contacts.normalizedEmail, firstName: contacts.firstName, company: contacts.company })
    .from(contacts)
    .where(and(isNull(contacts.archivedAt), isNotNull(contacts.firstName), isNotNull(contacts.company), notStory))
    .orderBy(order)
    .offset(offset)
    .limit(limit);
};

/** Written as the engine leaves them, frozen and printed as a release leaves them. Nothing is sent. */
async function peopleDueByHand(ctx: SeedCtx): Promise<void> {
  const { db, now } = ctx;
  const tamsinId = ctx.tamsin.id;
  const [seq] = await db.select().from(sequences).where(eq(sequences.name, "After the trade show")).limit(1);
  if (!seq) return;
  const [has] = await db.select({ id: enrolments.id }).from(enrolments).where(eq(enrolments.sequenceId, seq.id)).limit(1);
  if (has) return;
  const live = (await sequenceWithVersions(db, seq.id))?.live;
  const [box] = await db.select().from(outreachMailboxes).where(eq(outreachMailboxes.address, "tamsin@larkmoor-mail.example")).limit(1);
  if (!live || !box) return;
  const steps = live.definition.steps;
  const first = steps.find((s) => s.kind === "email");
  const linkedin = steps.find((s) => s.kind === "linkedin");
  const task = steps.find((s) => s.kind === "task");
  if (!first || !linkedin || !task) return;
  const sentAt = new Date(now.getTime() - 86_400_000);
  const dueAt = new Date(now.getTime() - 3_600_000);
  const subject = "Good to meet you";
  for (const [i, p] of (await demoPeople(ctx, 14, 3)).entries()) {
    const hand = i < 2 ? linkedin : task;
    const enrolmentId = newId("enr");
    const stepRowId = newId("esr");
    const messageId = `<${stepRowId}@larkmoor-mail.example>`;
    await db.insert(enrolments).values({ id: enrolmentId, sequenceId: seq.id, versionId: live.id, contactId: p.id, mailboxId: box.id, state: "active", basis: "cold", region: "US", ruleVersionId: DEFAULT_RULE_VERSION_ID, addressKind: "named", subscriber: "corporate", address: p.email, frozen: { sender_name: "Tamsin Reed", signature: box.signature ?? "Tamsin Reed", reason: "Met Tamsin at the Columbus trade show" }, stepId: hand.id, thread: { message_id: messageId, provider_thread: `thr-show-${i}`, subject }, enteredBy: tamsinId, enteredVia: "screen", releasedBy: tamsinId, releasedAt: sentAt, createdAt: sentAt });
    const text = `Hi ${p.firstName},\n\nGood to meet you, and thanks for the time.`;
    await db.insert(enrolmentSteps).values({ id: stepRowId, enrolmentId, stepId: first.id, kind: "email", state: "sent", variant: "a", dueAt: sentAt, doneAt: sentAt, doneVia: "system", messageId, providerId: `seed-show-${i}`, text });
    await db.insert(outreachMessages).values({ id: newId("oms"), mailboxId: box.id, enrolmentId, contactId: p.id, stepRowId, direction: "out", messageId, providerId: `seed-show-${i}`, providerThread: `thr-show-${i}`, fromAddress: box.address, toAddress: p.email, subject, text, at: sentAt });
    await db.insert(enrolmentSteps).values({ id: newId("esr"), enrolmentId, stepId: hand.id, kind: hand.kind, state: "open", dueAt });
  }
  for (const row of await db.select().from(enrolments).where(eq(enrolments.sequenceId, seq.id))) {
    const seen = await enrolmentNow(db, row, live.fingerprint);
    await db.update(enrolments).set({ frozen: seen.frozen, print: seen.print, releasedPrint: seen.print }).where(eq(enrolments.id, row.id));
  }
}

/**
 * Through outreach's own writers. The address check is told the domain receives mail (`mx`), so no DNS
 * is asked. Idempotent by the reasons' seed references.
 */
async function prospectsWithReasons(ctx: SeedCtx): Promise<void> {
  const { db, now, tamsin } = ctx;
  const [had] = await db.select({ id: prospectReasons.id }).from(prospectReasons).where(like(prospectReasons.sourceRef, "seed:%")).limit(1);
  if (had) return;
  const day = (n: number) => new Date(now.getTime() - n * 86_400_000);
  const said = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  // The score reason goes to the person scoring's demo scored highest; the other three to the first people
  // `listProspects` gives. Nobody already in a sequence.
  const free = sql`NOT EXISTS (SELECT 1 FROM enrolments e WHERE e.contact_id = ${contacts.id})`;
  const [top] = await db
    .select({ id: contacts.id, email: contacts.normalizedEmail, firstName: contacts.firstName, company: contacts.company, value: contactScores.value })
    .from(contactScores)
    .innerJoin(contacts, eq(contacts.id, contactScores.contactId))
    .where(and(eq(contactScores.scoreKey, "main"), isNull(contacts.archivedAt), isNotNull(contacts.company), free))
    .orderBy(desc(contactScores.value))
    .limit(1);
  const first = await db
    .select({ id: contacts.id, email: contacts.normalizedEmail, firstName: contacts.firstName, company: contacts.company })
    .from(contacts)
    .where(and(isNull(contacts.archivedAt), isNotNull(contacts.firstName), isNotNull(contacts.company), free))
    .orderBy(contacts.id)
    .limit(4);
  const people = (top ? [top, ...first.filter((p) => p.id !== top.id)] : first).slice(0, 4);
  if (people.length < 4) return;
  const points = top ? Math.round(Number(top.value)) : 72;
  const reasons = people.map((p, i) => {
    const company = p.company!;
    return [
      { kind: "score" as const, words: `Reached ${points} points on ${said(day(1))}: the pricing page twice, the depot guide`, source: "scoring" as const, by: null },
      { kind: "signal" as const, words: `Said ${company} is looking for racking for a second warehouse`, sourceUrl: "https://social.larkmoor-supply.example/@larkmoor", source: "listening" as const, by: null },
      { kind: "news" as const, words: `${company} announced a new distribution site in Columbus`, sourceUrl: "https://news.larkmoor-supply.example/columbus", source: "person" as const, by: tamsin },
      { kind: "job_ad" as const, words: `${company} is hiring a warehouse manager for its new site`, sourceUrl: "https://jobs.larkmoor-supply.example/warehouse-manager", source: "person" as const, by: tamsin },
    ][i]!;
  });
  for (const [i, p] of people.entries()) {
    const r = reasons[i]!;
    const done = await addReason(db, r.by, { contactId: p.id, kind: r.kind, words: r.words, sourceUrl: "sourceUrl" in r ? r.sourceUrl : null, sourceRef: `seed:${i}`, seenAt: day(i + 1) }, { source: r.source, now });
    if ("error" in done) throw new Error(`outreach seed: ${done.error}`);
    const [prospect] = await db.select({ id: prospects.id }).from(prospects).where(eq(prospects.contactId, p.id)).limit(1);
    if (prospect && p.email) await checkAddress(db, p.email, { prospectId: prospect.id, mx: true, now });
  }
}

const CALLS_SEQUENCE = "Cold stores, every channel";
/** A caller of the practice Cape's who is nobody in Swift. */
const PRACTICE_CAPE_CALLER = "kofi@larkmoor-supply.example";

/** In the order the people are chosen. */
const CALL_STORY: Array<{ call?: PracticeCall; capeNumber?: false; wa?: PracticeCulpeoPerson; agreed?: true; waits?: true }> = [
  { call: { key: "interested", category: "connected", contact: true, optOut: false, durationSec: 312, afterMinutes: 50, note: "Opening a second cold store in Dayton in March. Wants a site visit to measure for 40 bays." } },
  { call: { key: "meeting_booked", category: "connected", contact: true, optOut: false, durationSec: 540, afterMinutes: 75, note: "Booked a site visit for Thursday at 10:00 with their facilities lead, Sam Ortiz." } },
  { call: { key: "no_answer", category: "no-contact", contact: false, optOut: false, durationSec: 28, afterMinutes: 30, note: "Rang out, no voicemail box." }, agreed: true, wa: { number: true, reports: [{ kind: "delivered", afterMinutes: 4 }, { kind: "wrote", afterMinutes: 240 }] } },
  { call: { key: "left_voicemail", category: "no-contact", contact: false, optOut: false, durationSec: 41, afterMinutes: 40, note: "Left a message about the new site, with Tamsin's direct line." }, agreed: true, wa: { number: true, reports: [{ kind: "delivered", afterMinutes: 6 }] } },
  { call: { key: "wrong_number", category: "connected", contact: false, optOut: false, durationSec: 35, afterMinutes: 20, note: "The number is a dental practice's front desk. Fennec needs the right one." }, agreed: true, wa: { number: false } },
  { capeNumber: false, wa: { number: true } },
  { call: { key: "left_voicemail", category: "no-contact", contact: false, optOut: false, durationSec: 38, afterMinutes: 55, note: "Voicemail. Said we would send the site checklist." }, agreed: true, wa: { number: true, us: true } },
  { call: { key: "machine_no_message", category: "no-contact", contact: false, optOut: false, durationSec: 22, afterMinutes: 25, note: "A machine picked up; no message left." }, agreed: true, wa: { number: true, reports: [{ kind: "failed", afterMinutes: 3, code: "meta_131026" }] } },
  { call: { key: "no_answer", category: "no-contact", contact: false, optOut: false, durationSec: 30, afterMinutes: 35, note: "No answer at the depot line." }, agreed: true, wa: { number: true } },
  { waits: true },
  { waits: true },
  { waits: true },
];

/**
 * The fourth's WhatsApp sends read receipts, 25 minutes after it went. The person who wrote back has one
 * that sends none: their message stays "Delivered", never "Not read".
 */
const READ_AFTER_MINUTES: Record<number, number> = { 3: 25 };
function withReadReceipt(i: number, wa: PracticeCulpeoPerson): PracticeCulpeoPerson {
  const after = READ_AFTER_MINUTES[i];
  return after === undefined ? wa : { ...wa, reports: [...(wa.reports ?? []), { kind: "read", afterMinutes: after }] };
}

/**
 * It needs the practice Cape and the practice Culpeo (`CAPE_FAKE_DIR`, `CULPEO_FAKE_DIR`): without both
 * nothing is written. The first email is written as the engine leaves it, then the product's own passes
 * run hour by hour over the days since. Idempotent by the sequence's name.
 */
export async function seedCallsAndWhatsApp(ctx: SeedCtx): Promise<void> {
  const { db } = ctx;
  const { CAPE_FAKE_DIR: capeDir, CULPEO_FAKE_DIR: culpeoDir } = env();
  if (!capeDir || !culpeoDir) return;
  if ((await db.select({ id: sequences.id }).from(sequences).where(eq(sequences.name, CALLS_SEQUENCE)).limit(1)).length) return;
  const [box] = await db.select().from(outreachMailboxes).where(eq(outreachMailboxes.address, "tamsin@larkmoor-mail.example")).limit(1);
  if (!box) return;
  // The story gives each a Fennec id of its own: never someone who has one already (a won deal's person
  // would lose the deal's credit), nor anyone another part's story names.
  const people = await freePeople(ctx, CALL_STORY.length, true);
  if (people.length < CALL_STORY.length) return;
  // The preview's worker runs the same passes at the present hour: it leaves the two practice products
  // alone meanwhile.
  for (const dir of [capeDir, culpeoDir]) holdPracticeForSeed(dir, true);
  try {
    await callsAndWhatsAppStory(ctx, people, capeDir, culpeoDir, box);
  } finally {
    for (const dir of [capeDir, culpeoDir]) holdPracticeForSeed(dir, false);
  }
}

async function callsAndWhatsAppStory(ctx: SeedCtx, people: Person[], capeDir: string, culpeoDir: string, box: typeof outreachMailboxes.$inferSelect): Promise<void> {
  const { db, tamsin, now } = ctx;
  const day = (n: number) => new Date(now.getTime() - n * OUTREACH_DAY);

  // Written fresh with the story (a fresh database starts their books again).
  for (const dir of [capeDir, culpeoDir]) rmSync(join(dir, "book.json"), { force: true });
  const fennecIds = people.map((p, i) => `fen_calls_${String(i + 1).padStart(2, "0")}`);
  // Tamsin made the first four and reads their notes; Kofi, a caller of Cape's alone, made the rest, so
  // Tamsin is told only that a note exists.
  writePracticeCapePeople(capeDir, Object.fromEntries(CALL_STORY.map((s, i) => [fennecIds[i]!, s.capeNumber === false ? { number: false } : { number: true, ...(s.call ? { call: { ...s.call, agent: i < 4 ? tamsin.email : PRACTICE_CAPE_CALLER } } : {}) }])));
  writePracticeCapeCallers(capeDir, { [tamsin.email]: { teamLead: false }, [PRACTICE_CAPE_CALLER]: { teamLead: false } });
  writePracticeCulpeoPeople(culpeoDir, Object.fromEntries(CALL_STORY.flatMap((s, i) => (s.wa ? [[fennecIds[i]!, withReadReceipt(i, s.wa)] as const] : []))));
  writePracticeTemplates(culpeoDir, [
    { name: "site_visit_follow_up", language: "en_US", category: "MARKETING", status: "APPROVED" },
    { name: "delivery_window", language: "en_US", category: "UTILITY", status: "APPROVED" },
    { name: "spring_racking_offer", language: "en_US", category: "MARKETING", status: "PAUSED" },
  ]);

  const s = refusedOr(CALLS_SEQUENCE, await createSequence(db, tamsin, { starter: "new_site_openings", name: CALLS_SEQUENCE, timeZone: "America/New_York" }, day(14)));
  const def = structuredClone(workingVersion((await sequenceWithVersions(db, s.id))!)!.definition);
  def.mailbox_ids = [box.id];
  const call = def.steps.findIndex((step) => step.kind === "call");
  def.steps.splice(call + 1, 0, { kind: "whatsapp", after_days: 1, template: { name: "site_visit_follow_up", language: "en_US" }, variables: { "1": "{{first_name|there}}", "2": "{{company|your site}}" } } as never);
  const saved = refusedOr("every channel's steps", await updateSequence(db, tamsin, s.id, { definition: def, description: "Cold-store operators opening a new site, by every channel: mail, a call, WhatsApp and LinkedIn.", via: "screen" }, day(14)));
  refusedOr("every channel's start", await startSequence(db, tamsin, s.id, { fingerprint: saved.version.fingerprint, via: "screen" }, day(13)));
  const live = (await sequenceWithVersions(db, s.id))!.live!;
  const [first] = live.definition.steps;
  const subject = (first as { subject: string }).subject;

  // The three still waiting on Cape's list. Counted in business days: a fixed number of days holds one too
  // many on a Thursday.
  const waiting = [3, 4, 5, 6].map(day).find((d) => addBusinessDays(d, 2, s.timeZone) <= day(1))!;
  for (const [i, p] of people.entries()) {
    const story = CALL_STORY[i]!;
    await db.execute(sql`UPDATE contacts SET fennec_contact_id = ${fennecIds[i]!} WHERE id = ${p.id}`);
    const entered = new Date((story.waits ? waiting : day(12)).getTime() + i * 13 * 60_000);
    // As recordAgreement keeps it, on the day they gave it (the rows are append-only).
    if (story.agreed) await db.insert(channelPermissions).values({ id: newId("chp"), contactId: p.id, channel: "whatsapp", state: "granted", wording: "Ticked on the site survey form: Larkmoor may message me on WhatsApp about the new site", source: "person", evidence: { from: "person" }, recordedBy: tamsin.id, at: day(20) });
    const enrolmentId = newId("enr");
    const thread = `thr-cold-${i}`;
    await db.insert(enrolments).values({ id: enrolmentId, sequenceId: s.id, versionId: live.id, contactId: p.id, mailboxId: box.id, state: "active", basis: "cold", region: "US", ruleVersionId: DEFAULT_RULE_VERSION_ID, addressKind: "named", subscriber: "corporate", address: p.email, frozen: { sender_name: "Tamsin Reed", signature: box.signature ?? "Tamsin Reed", reason: `${p.company} is opening a new cold store` }, stepId: first!.id, enteredBy: tamsin.id, enteredVia: "screen", releasedBy: tamsin.id, releasedAt: entered, createdAt: entered });
    const text = `Hi ${p.firstName},\n\nI hear ${p.company} is opening a new site. Cold stores are hard on racking: we fit bays rated for the cold, and can measure up in a morning.\n\nTamsin`;
    const sent = await sentEmail(ctx, { enrolmentId, contactId: p.id, mailboxId: box.id, from: box.address, to: p.email!, stepId: first!.id, at: entered, subject, text, thread });
    await db.update(enrolments).set({ thread: { message_id: sent.messageId, provider_thread: thread, subject } }).where(eq(enrolments.id, enrolmentId));
    const [row] = await db.select().from(enrolments).where(eq(enrolments.id, enrolmentId));
    await moveOn(db, row!, live.definition, s.timeZone, entered);
    const seen = await enrolmentNow(db, row!, live.fingerprint);
    await db.update(enrolments).set({ frozen: seen.frozen, print: seen.print, releasedPrint: seen.print }).where(eq(enrolments.id, enrolmentId));
  }

  // An hour at a time: each step that fell due gets its row (for these people only), then the call sync
  // and the channels' pass run.
  for (let at = day(12).getTime(); at <= now.getTime(); at += 3_600_000) {
    const t = new Date(at);
    await db.execute(sql`
      INSERT INTO enrolment_steps (id, enrolment_id, step_id, kind, state, due_at)
      SELECT 'esr_' || substr(md5(e.id || e.step_id), 1, 16), e.id, e.step_id, st ->> 'kind', CASE WHEN st ->> 'kind' IN ('linkedin', 'task') THEN 'open' ELSE 'due' END, e.next_at
      FROM enrolments e JOIN sequence_versions v ON v.id = e.version_id
      CROSS JOIN LATERAL jsonb_array_elements(v.definition -> 'steps') st
      WHERE e.sequence_id = ${s.id} AND e.state = 'active' AND e.next_at <= ${t.toISOString()}::timestamptz AND st ->> 'id' = e.step_id
      ON CONFLICT (enrolment_id, step_id) DO NOTHING`);
    await runCapeSync(db, null, t);
    await runWhatsAppPass(db, t);
  }
}
