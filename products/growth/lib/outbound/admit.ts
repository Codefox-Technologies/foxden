import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import type { ContactRow } from "@/lib/audience/contacts";
import { companyAddress } from "@/lib/company/address";
import type { DbOrTx } from "@/lib/db/client";
import { channelPermissions, contacts, enrolments, fennecDeals, instanceSettings, outreachBlockedCompanies, outreachMailboxes, sequences, suppressions, users, type AddressVerdict, type EnrolmentFrozen, type ProspectRow } from "@/lib/db/schema";
import { isFresh, linkState, linked } from "@/lib/fennec/state";
import { checkAddress } from "./address-check";
import { askState } from "./ask";
import { basisOf, signedUpSql } from "./basis";
import { inDeals } from "./deals";
import type { SequenceDefinition } from "./definition";
import { decide, type AddressKind, type Basis, type Subscriber } from "./rules/decide";
import type { RegionRule } from "./rules/schema";
import { ruleFor } from "./rules/store";
import { stopUrl } from "./tokens";
import { variantsFor } from "./variants";
import { ADMIT_WORDS, FOOT_WORDS } from "./words";

/**
 * Each answer carries the frozen parts a release would fix, so the preview, the ask and the release all draw the same
 * thing.
 */

export interface AdmitPerson {
  contact: ContactRow;
  prospect: ProspectRow | null;
  /** Resolved by the caller (a reason id, else the prospect's newest unexpired reason). */
  reasonWords: string | null;
  lines: Record<string, string>;
}

export interface Admitted {
  answer: "in";
  /** As it would go, lower case. */
  address: string;
  mailboxId: string;
  basis: Basis;
  region: string;
  ruleVersionId: string;
  rule: RegionRule;
  addressKind: AddressKind;
  subscriber: Subscriber;
  /** `ask_once` sends the one ask instead (a rule that asks). */
  askOnce: boolean;
  /** They go in although Fennec has them as a customer or in an open deal: the sentence that says so; else null. */
  inDeal: string | null;
  frozen: EnrolmentFrozen;
}

/** A word a count can be grouped by: a journey keeps it as its step run's detail (`ACTION_SKIP_WORDS`). */
export type AdmitOutWhy =
  | "no_address"
  | `address_${Exclude<AddressVerdict, "ok">}`
  | "do_not_mail"
  | "was_on_do_not_mail"
  | "said_no"
  | "fennec_stale"
  | "blocked_company"
  | "in_deal"
  | "already_in_sequence"
  | "in_another_sequence"
  | "rule_refused"
  | "reason_needed"
  | "no_mailbox"
  | "postal_missing";

export type AdmitAnswer = Admitted | { answer: "out"; words: string; why: AdmitOutWhy };

export type FootSettings = Pick<typeof instanceSettings.$inferSelect, "outreachSourceWords" | "outreachPrivacyUrl">;

export function footFor(rule: RegionRule, ruleVersionId: string, input: { signature: string; senderName: string; contactId: string; settings: FootSettings; postalAddress: string | null }): { lines: string[]; postalMissing: boolean } {
  const out: string[] = [];
  const carry = rule.must_carry;
  if (carry.postal_address) {
    if (!input.postalAddress) return { lines: out, postalMissing: true };
    out.push(input.postalAddress);
  }
  if (carry.contact_details) out.push(`Reply to this address, or write to ${input.senderName}.`);
  if (carry.ad_notice) out.push(carry.ad_notice);
  if (carry.source_line) out.push(input.settings.outreachSourceWords.outreach ?? "I found your details through a business contact database.");
  if (carry.objection_line) out.push("You can tell me to stop at any time and I will.");
  if (carry.privacy_link && input.settings.outreachPrivacyUrl) out.push(`Our privacy notice: ${input.settings.outreachPrivacyUrl}`);
  out.push(FOOT_WORDS.stopLine(stopUrl(input.contactId)));
  return { lines: out, postalMissing: false };
}

const identity = (signature: string, senderName: string): string => signature.trim() || senderName;

export interface AdmitOpts {
  now?: Date;
  /** A test's fake DNS; unset: the check's own answer. */
  mx?: (address: string) => boolean | undefined;
  /** Where a rule asks for one. */
  postalAddress?: string | null;
  /** Read by the caller so a batch reads it once. */
  oneAtATime?: boolean;
  /** Someone already in it is always left out (one live enrolment each). */
  sequenceId?: string;
  /**
   * Whoever a person adding them on screen chose (contact ids), or everyone, for a journey's step (the company chose
   * that path) and an ask (a person decides on it).
   */
  evenInDeal?: readonly string[] | "everyone";
  /** Handed over from Fennec: their deals are not asked about, and they need no new reason. */
  handedOver?: boolean;
}

export async function admitBatch(dbx: DbOrTx, def: SequenceDefinition, people: AdmitPerson[], opts: AdmitOpts = {}): Promise<AdmitAnswer[]> {
  const now = opts.now ?? new Date();
  const ids = people.map((p) => p.contact.id);
  const emails = people.map((p) => p.contact.normalizedEmail);
  const hasEmailStep = def.steps.some((s) => s.kind === "email");
  const fennecIds = people.map((p) => p.contact.fennecContactId).filter((v): v is string => v !== null);
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  const [blocked, onDoNotMail, dealRows, live, boxes, settingsRows, fresh, permissions, releasedToday] = await Promise.all([
    dbx.select({ domain: outreachBlockedCompanies.domain }).from(outreachBlockedCompanies),
    emails.length ? dbx.select({ email: suppressions.normalizedEmail, removedAt: suppressions.removedAt, removedBy: users.kind }).from(suppressions).leftJoin(users, eq(users.id, suppressions.removedBy)).where(inArray(suppressions.normalizedEmail, emails)) : [],
    fennecIds.length
      ? dbx.select({ contacts: fennecDeals.contactFennecIds, status: fennecDeals.status }).from(fennecDeals).where(and(inArray(fennecDeals.status, ["open", "won"]), isNull(fennecDeals.goneAt)))
      : [],
    ids.length ? dbx.select({ contactId: enrolments.contactId, sequenceId: enrolments.sequenceId, state: enrolments.state, name: sequences.name }).from(enrolments).innerJoin(sequences, eq(sequences.id, enrolments.sequenceId)).where(and(inArray(enrolments.contactId, ids), inArray(enrolments.state, ["waiting", "active", "paused"]))) : [],
    dbx.select({ id: outreachMailboxes.id, address: outreachMailboxes.address, signature: outreachMailboxes.signature, state: outreachMailboxes.state, removedAt: outreachMailboxes.removedAt, ownerName: users.name }).from(outreachMailboxes).innerJoin(users, eq(users.id, outreachMailboxes.ownerId)),
    dbx.select({ outreachSourceWords: instanceSettings.outreachSourceWords, outreachPrivacyUrl: instanceSettings.outreachPrivacyUrl, oneAtATime: instanceSettings.outreachOneAtATime }).from(instanceSettings).limit(1),
    linked() ? linkState(dbx) : null,
    ids.length
      ? dbx.select({ contactId: channelPermissions.contactId, state: channelPermissions.state }).from(channelPermissions).where(and(inArray(channelPermissions.contactId, ids), eq(channelPermissions.channel, "outreach"))).orderBy(desc(channelPermissions.at))
      : [],
    dbx.select({ mailboxId: enrolments.mailboxId, n: sql<number>`count(*)::int` }).from(enrolments).where(and(gte(enrolments.releasedAt, todayStart))).groupBy(enrolments.mailboxId),
  ] as const);

  const settings = settingsRows[0] ?? { outreachSourceWords: {}, outreachPrivacyUrl: null, oneAtATime: true };
  const postalAddress = opts.postalAddress ?? (await companyAddress(dbx));
  const blockedDomains = new Set(blocked.map((b) => b.domain));
  const stopped = new Set(onDoNotMail.filter((s) => !s.removedAt).map((s) => s.email));
  // Only a manager's own hand opens them to outreach again. Any other way off (they signed up again, Fennec cleared its
  // flag, an agent) lets marketing mail go and nothing more.
  const cameOff = new Set(onDoNotMail.filter((s) => s.removedAt && s.removedBy !== "person").map((s) => s.email));
  // A person's outreach agreement is whatever their newest row says.
  const latest = new Map<string, string>();
  for (const p of permissions) if (!latest.has(p.contactId)) latest.set(p.contactId, p.state);
  const agreed = new Set([...latest].filter(([, state]) => state === "granted").map(([id]) => id));
  // Their own no lasts until a person records a yes.
  const saidNo = new Map([...latest].filter((e): e is [string, "withdrawn" | "refused"] => e[1] === "withdrawn" || e[1] === "refused"));
  const signedUp = new Set(
    ids.length
      ? (await dbx.select({ id: contacts.id }).from(contacts).where(and(inArray(contacts.id, ids), signedUpSql()))).map((r) => r.id)
      : [],
  );
  const dealByContact = new Map<string, "open" | "won">();
  for (const d of dealRows) for (const c of d.contacts) if (fennecIds.includes(c) && !dealByContact.has(c)) dealByContact.set(c, d.status as "open" | "won");
  const inThis = new Map(live.filter((l) => l.sequenceId === opts.sequenceId).map((l) => [l.contactId!, l.name]));
  const busyContact = new Map(live.filter((l) => l.sequenceId !== opts.sequenceId && (l.state === "active" || l.state === "paused")).map((l) => [l.contactId!, l.name]));
  const fennecFresh = fresh === null || isFresh(fresh, now);
  const load = new Map(releasedToday.map((r) => [r.mailboxId!, r.n]));
  const active = boxes.filter((b) => def.mailbox_ids.includes(b.id) && !b.removedAt && b.state === "active").sort((a, b) => (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0) || (a.id < b.id ? -1 : 1));
  const oneAtATime = opts.oneAtATime ?? settings.oneAtATime;

  const asked = opts.handedOver ? [] : people.map((p) => ({ contactId: p.contact.id, fennecContactId: p.contact.fennecContactId }));
  const deals = await inDeals(dbx, asked);

  const ruleCache = new Map<string, Awaited<ReturnType<typeof ruleFor>>>();
  const ruleOf = async (region: string) => {
    const key = region || "*";
    if (!ruleCache.has(key)) ruleCache.set(key, await ruleFor(dbx, key));
    return ruleCache.get(key)!;
  };

  const out: AdmitAnswer[] = [];
  for (const person of people) {
    const contact = person.contact;
    const name = contact.firstName || contact.email.split("@")[0] || "This person";
    const address = contact.email.trim().toLowerCase();
    const domain = address.split("@")[1] ?? "";
    if (hasEmailStep && !address) {
      out.push({ answer: "out", words: ADMIT_WORDS.noAddress(name), why: "no_address" });
      continue;
    }
    if (address) {
      const mx = opts.mx?.(address);
      const check = await checkAddress(dbx, address, mx === undefined ? {} : { mx });
      if (check.verdict !== "ok") {
        out.push({ answer: "out", words: ADMIT_WORDS.addressCheck(name, check.words), why: `address_${check.verdict}` });
        continue;
      }
    }
    if (stopped.has(contact.normalizedEmail)) {
      out.push({ answer: "out", words: ADMIT_WORDS.doNotMail(name), why: "do_not_mail" });
      continue;
    }
    if (cameOff.has(contact.normalizedEmail)) {
      out.push({ answer: "out", words: ADMIT_WORDS.cameOffDoNotMail(name), why: "was_on_do_not_mail" });
      continue;
    }
    if (saidNo.has(contact.id)) {
      out.push({ answer: "out", words: ADMIT_WORDS.saidNo(name, saidNo.get(contact.id)!), why: "said_no" });
      continue;
    }
    if (!fennecFresh) {
      out.push({ answer: "out", words: ADMIT_WORDS.fennecStale(name), why: "fennec_stale" });
      continue;
    }
    if (domain && blockedDomains.has(domain)) {
      out.push({ answer: "out", words: ADMIT_WORDS.blockedCompany(name, domain), why: "blocked_company" });
      continue;
    }
    const deal = contact.fennecContactId ? dealByContact.get(contact.fennecContactId) : undefined;
    const inDeal = deals.get(contact.id) ?? null;
    if (inDeal && opts.evenInDeal !== "everyone" && !opts.evenInDeal?.includes(contact.id)) {
      out.push({ answer: "out", words: ADMIT_WORDS.inDeal(name, inDeal), why: "in_deal" });
      continue;
    }
    if (inThis.has(contact.id)) {
      out.push({ answer: "out", words: ADMIT_WORDS.alreadyIn(name, inThis.get(contact.id) ?? "this sequence"), why: "already_in_sequence" });
      continue;
    }
    if (oneAtATime && busyContact.has(contact.id)) {
      out.push({ answer: "out", words: ADMIT_WORDS.inAnother(name, busyContact.get(contact.id) ?? "another sequence"), why: "in_another_sequence" });
      continue;
    }
    const region = person.prospect?.region || "*";
    const { versionId, rule } = await ruleOf(region);
    const addressKind: AddressKind = person.prospect?.addressKind ?? "named";
    const subscriber: Subscriber = person.prospect?.subscriber ?? "unknown";
    const basis: Basis = basisOf({ agreed: agreed.has(contact.id), customer: deal === "won", record: contact.fennecRecord, signedUp: signedUp.has(contact.id) });
    const firstElectronic = def.steps.find((s) => s.kind === "email" || s.kind === "linkedin" || s.kind === "whatsapp") ?? def.steps[0]!;
    const asPerson = { name, region, addressKind, soleTrader: person.prospect?.soleTrader ?? null, subscriber, basis, enquiredAt: null };
    const firstAnswer = decide(asPerson, { kind: firstElectronic.kind, at: now }, rule);
    // A No, or an ask that went unanswered, is never asked again.
    const decision = firstAnswer.answer === "ask_once" ? decide({ ...asPerson, ask: await askState(dbx, contact.id) }, { kind: firstElectronic.kind, at: now }, rule) : firstAnswer;
    if (decision.answer === "refused" || decision.answer === "wait") {
      out.push({ answer: "out", words: ADMIT_WORDS.refused(name, decision.words), why: "rule_refused" });
      continue;
    }
    if (basis === "cold" && !person.reasonWords && !opts.handedOver) {
      out.push({ answer: "out", words: ADMIT_WORDS.reasonNeeded(name), why: "reason_needed" });
      continue;
    }
    if (active.length === 0) {
      out.push({ answer: "out", words: ADMIT_WORDS.addressCheck(name, "no mailbox in this sequence can send"), why: "no_mailbox" });
      continue;
    }
    const mailbox = active[0]!;
    const senderName = mailbox.ownerName ?? mailbox.address;
    const foot = footFor(rule, versionId, { signature: mailbox.signature, senderName, contactId: contact.id, settings, postalAddress });
    if (foot.postalMissing) {
      out.push({ answer: "out", words: ADMIT_WORDS.addressCheck(name, `the ${region === "*" ? "default" : region} rule asks for a postal address, and the company's address is not set`), why: "postal_missing" });
      continue;
    }
    out.push({
      answer: "in",
      address,
      mailboxId: mailbox.id,
      basis,
      region,
      ruleVersionId: versionId,
      rule,
      addressKind,
      subscriber,
      askOnce: decision.answer === "ask_once",
      inDeal: inDeal && ADMIT_WORDS.inDealNow(name, inDeal),
      frozen: {
        reason: person.reasonWords ?? null,
        lines: person.lines,
        variants: variantsFor(contact.id, def),
        booking_link: null,
        sender_name: senderName,
        signature: identity(mailbox.signature, senderName),
        foot: { lines: foot.lines, rule_version_id: versionId },
      },
    });
  }
  return out;
}
