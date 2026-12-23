import { and, desc, eq, getTableColumns, inArray, isNotNull, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { clampLimit } from "@codefox/shared/list/params.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { readerCompany, type ReaderCompany } from "@/lib/campaigns/reader";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { contacts, testimonialReleases, testimonials, type PersonAgreement, type ClickAgreement, type NameAs, type TestimonialAgreement, type TestimonialEvidence, type TestimonialSource, type TestimonialState, type TestimonialWithdrawal } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { tellManagers } from "@/lib/notifications/tell";
import { cleanWords, cutWhole } from "./clean";
import { ownPage } from "./reviews";
import { agreementToken, agreementUrl, readAgreementToken, readTestimonialToken, readWithdrawToken } from "./tokens";
import { TESTIMONIAL_COPY, TESTIMONIAL_LIMITS, TESTIMONIAL_REFUSE } from "./words";
import { testimonialAgreed } from "@/lib/outgoing-events/feedback";
import { decodeCursor, encodeCursor } from "@/lib/cursor";

/**
 * The one home of a customer's words in Growth, and of their agreement to their use. The evidence is a history: each
 * agreement and withdrawal is appended and nothing is ever rewritten or cleared. Once agreed, the words never change:
 * new words are a new testimonial with its own agreement, and a withdrawn one is not given again through the same
 * link.
 */

export type TestimonialRow = typeof testimonials.$inferSelect;

/** As the email check matches them: lower case, each word's letters and digits, one space between. */
export function wordsKeyOf(text: string): string {
  return wordsOf(text).join(" ");
}

export function wordsOf(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

export function shownAsOf(name: string, nameAs: NameAs): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (nameAs === "none" || parts.length === 0) return "";
  if (nameAs === "initial" && parts.length > 1) return `${parts[0]} ${parts[parts.length - 1]!.charAt(0).toUpperCase()}.`;
  return parts.join(" ");
}

export function attributionOf(t: Pick<TestimonialRow, "shownAs" | "authorDetail" | "nameAs">): string {
  return [t.shownAs, t.nameAs === "none" ? "" : t.authorDetail].filter(Boolean).join(", ");
}

/** With whether its contact is archived (here, or in Fennec). */
export type QuotedRow = TestimonialRow & { contactArchived?: boolean };

/** Agreed, not withdrawn, and its contact not archived. What the studio, a page and the email check all ask. */
export function testimonialUse(t: QuotedRow | null): { ok: true; words: string; attribution: string } | { ok: false; why: "gone" | "waiting" | "withdrawn" | "archived" } {
  if (!t) return { ok: false, why: "gone" };
  if (t.state !== "agreed") return { ok: false, why: t.state };
  if (t.contactArchived) return { ok: false, why: "archived" };
  return { ok: true, words: t.text, attribution: attributionOf(t) };
}

const withContact = { ...getTableColumns(testimonials), contactArchived: sql<boolean>`(${contacts.archivedAt} IS NOT NULL)` };

/**
 * For words kept from a call or a meeting before the speaker was linked, the contact with the speaker's address (an
 * erase's trigger reads them the same way).
 */
export const ITS_CONTACT = or(eq(contacts.id, testimonials.contactId), and(isNull(testimonials.contactId), sql`${contacts.normalizedEmail} = lower(${testimonials.speakerEmail})`))!;

export function quoteBlockFor(t: TestimonialRow): { content: Array<{ type: "text"; text: string }>; attribution: string; testimonialId: string } | null {
  const use = testimonialUse(t);
  if (!use.ok) return null;
  return { content: [{ type: "text", text: use.words }], attribution: use.attribution, testimonialId: t.id };
}

/** Or null. */
export const latestAgreement = (t: Pick<TestimonialRow, "evidence">): TestimonialAgreement | null => (t.evidence.filter((e): e is TestimonialAgreement => e.kind !== "withdrawal").at(-1) ?? null);
/** In one statement: nothing before it is read back and written again. */
const appended = (entry: TestimonialEvidence) => sql`${testimonials.evidence} || ${JSON.stringify([entry])}::jsonb`;

/**
 * Every agreed testimonial has a lasting page with Withdraw, and it works whatever happened since: the survey closed
 * or archived, quoting switched off, the company's own page removed.
 */
export type TestimonialPageView =
  | { state: "bad"; company: ReaderCompany }
  | { state: "gone"; company: ReaderCompany }
  /** Nothing was agreed through this link. */
  | { state: "closed"; company: ReaderCompany }
  | { state: "agreed"; company: ReaderCompany; agreedAt: Date; testimonialId: string }
  /** A withdraw-only link for words not agreed yet: nothing to withdraw, and nothing to agree here. */
  | { state: "not_yet"; company: ReaderCompany }
  | { state: "signing"; company: ReaderCompany }
  | { state: "withdrawn"; company: ReaderCompany; withdrawnAt: Date | null }
  | {
      state: "open";
      company: ReaderCompany;
      prompt: string;
      agreement: string;
      /** Null on a review request's own page. */
      waiting: TestimonialRow | null;
      defaults: { text: string; name: string; detail: string; nameAs: NameAs };
    };

interface Target {
  request?: { contactId: string; campaignId: string };
  testimonialId?: string;
  /** It withdraws agreed words, and agrees to nothing. */
  withdrawOnly?: boolean;
}

async function targetOf(dbx: DbOrTx, token: string): Promise<Target | "bad" | "gone"> {
  const request = readTestimonialToken(token);
  if (request) {
    const [contact] = await dbx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, request.contactId)).limit(1);
    if (!contact) return "gone";
    const rows = (await dbx.execute(sql`SELECT 1 FROM campaign_recipients WHERE campaign_id = ${request.campaignId} AND contact_id = ${request.contactId} AND state IN ('sent', 'delivered', 'complained') LIMIT 1`)) as unknown as unknown[];
    return rows.length ? { request } : "bad";
  }
  const agree = readAgreementToken(token);
  const withdrawOnly = agree ? null : readWithdrawToken(token);
  const named = agree ?? withdrawOnly;
  if (named) {
    const [row] = await dbx.select({ id: testimonials.id }).from(testimonials).where(eq(testimonials.id, named.testimonialId)).limit(1);
    return row ? { testimonialId: row.id, ...(withdrawOnly ? { withdrawOnly: true } : {}) } : "gone";
  }
  return "bad";
}

/** Its words are agreed by signing what the release locked, never by a click on its page meanwhile. */
async function releaseOutFor(dbx: DbOrTx, testimonialId: string): Promise<boolean> {
  const [out] = await dbx.select({ id: testimonialReleases.id }).from(testimonialReleases).where(and(eq(testimonialReleases.testimonialId, testimonialId), inArray(testimonialReleases.state, ["sending", "sent"]))).limit(1);
  return Boolean(out);
}

async function rowOf(dbx: DbOrTx, target: Target, opts: { lock?: boolean } = {}): Promise<TestimonialRow | null> {
  const where = target.testimonialId
    ? eq(testimonials.id, target.testimonialId)
    : and(eq(testimonials.contactId, target.request!.contactId), eq(testimonials.campaignId, target.request!.campaignId), eq(testimonials.source, "review_page"));
  const query = dbx.select().from(testimonials).where(where).limit(1);
  return (await (opts.lock ? query.for("update") : query))[0] ?? null;
}

/** Changes nothing. */
export async function readTestimonialPage(db: Db, token: string): Promise<TestimonialPageView> {
  const company = await readerCompany(db);
  const target = await targetOf(db, token);
  if (target === "bad") return { state: "bad", company };
  if (target === "gone") return { state: "gone", company };
  const row = await rowOf(db, target);
  if (row?.state === "agreed") return { state: "agreed", company, agreedAt: row.agreedAt ?? row.updatedAt, testimonialId: row.id };
  if (row?.state === "withdrawn") return { state: "withdrawn", company, withdrawnAt: row.withdrawnAt };
  if (target.withdrawOnly) return { state: "not_yet", company };
  if (row && (await releaseOutFor(db, row.id))) return { state: "signing", company };
  const page = await ownPage(db);
  if (!page) return { state: "closed", company };
  // Words a person added are shown with the name given them; a review request's page fills in nothing of the contact's,
  // since whoever holds the link sees it.
  return {
    state: "open",
    company,
    prompt: page.prompt ?? "",
    agreement: page.agreement ?? "",
    waiting: row,
    defaults: { text: row?.text ?? "", name: row?.authorName ?? "", detail: row?.authorDetail ?? "", nameAs: row?.nameAs ?? "full" },
  };
}

export interface PageInput {
  agree: boolean;
  text: unknown;
  name?: unknown;
  nameAs?: unknown;
  detail?: unknown;
  /** The sentence the page drew, which its `issued` token was bound to. */
  wording?: string;
}

export async function agreeFormWords(db: Db, token: string): Promise<string | null> {
  const view = await readTestimonialPage(db, token);
  return view.state === "open" ? view.agreement : null;
}

export interface RequestFacts {
  ip: string | null;
  userAgent: string | null;
  /** Though it signed nobody in (`./staff.ts`): kept with the agreement. */
  staffCookie?: boolean;
}

const NAME_AS: readonly NameAs[] = ["full", "initial", "none"];
const line = (v: unknown, max: number): string => (typeof v === "string" ? cutWhole(v.replace(/\s+/g, " ").trim(), max) : "");

function clickEvidence(wording: string, row: Pick<TestimonialRow, "text" | "shownAs" | "authorDetail">, page: ClickAgreement["page"], request: RequestFacts, now: Date): ClickAgreement {
  return {
    kind: "click",
    wording,
    text: row.text,
    shown_as: row.shownAs,
    detail: row.authorDetail,
    at: now.toISOString(),
    page,
    ip: request.ip ? cutWhole(request.ip, 64) : null,
    user_agent: request.userAgent ? cutWhole(request.userAgent, 400) : null,
    ...(request.staffCookie ? { staff_cookie: true } : {}),
  };
}

/**
 * Only a request with no words yet, or words that wait for their agreement, is agreed here: agreed words never change
 * through a link, and words withdrawn are not given again through it.
 */
export async function saveTestimonial(db: Db, token: string, input: PageInput, request: RequestFacts, now: Date = new Date()): Promise<"done" | "invalid" | "gone" | "closed" | "agreed" | "withdrawn" | "signing"> {
  const target = await targetOf(db, token);
  if (target === "bad") return "invalid";
  if (target === "gone") return "gone";
  // Others than the customer can see a signed release's link, so it never agrees to anything.
  if (target.withdrawOnly) return "invalid";
  if (!input.agree) return "invalid";
  const text = cleanWords(input.text, TESTIMONIAL_LIMITS.text);
  if (!text) return "invalid";
  const nameAs = NAME_AS.includes(input.nameAs as NameAs) ? (input.nameAs as NameAs) : "full";
  return db.transaction(async (tx): Promise<"done" | "closed" | "agreed" | "withdrawn" | "signing"> => {
    const existing = await rowOf(tx, target, { lock: true });
    if (existing?.state === "agreed") return "agreed";
    if (existing?.state === "withdrawn") return "withdrawn";
    // Agreed by signing, never by a click meanwhile. The row is locked, and a release is reserved only with it locked too
    // (`requestRelease`), so neither passes the other.
    if (existing && (await releaseOutFor(tx, existing.id))) return "signing";
    const page = await ownPage(tx);
    if (!page) return "closed";
    const contactId = existing?.contactId ?? target.request?.contactId ?? null;
    // None typed, and none is shown.
    const name = line(input.name, TESTIMONIAL_LIMITS.name) || existing?.authorName || "";
    const detail = line(input.detail, TESTIMONIAL_LIMITS.detail);
    const shown: NameAs = name ? nameAs : "none";
    const fields = { text, wordsKey: wordsKeyOf(text), authorName: name, nameAs: shown, shownAs: shownAsOf(name, shown), authorDetail: detail };
    const via: ClickAgreement["page"] = target.testimonialId ? "agreement_link" : "review_page";
    const agreement = clickEvidence(input.wording ?? page.agreement ?? "", fields, via, request, now);
    let id: string;
    if (existing) {
      id = existing.id;
      await tx.update(testimonials).set({ ...fields, state: "agreed", featured: false, evidence: appended(agreement), agreedAt: now, updatedAt: now }).where(eq(testimonials.id, id));
    } else {
      id = newId("tsm");
      await tx.insert(testimonials).values({ id, ...fields, contactId, campaignId: target.request!.campaignId, source: "review_page", state: "agreed", evidence: [agreement], agreedAt: now });
    }
    await writeAudit(tx, { actor: { type: "system" }, action: "testimonial.agreed", targetType: "testimonial", targetId: id, meta: { via } });
    await testimonialAgreed(tx, id, "link", now);
    return "done";
  });
}

/** Every manager is told. */
export async function withdrawTestimonialByToken(db: Db, token: string, now: Date = new Date(), request: RequestFacts = { ip: null, userAgent: null }): Promise<"done" | "invalid" | "gone"> {
  const target = await targetOf(db, token);
  if (target === "bad") return "invalid";
  if (target === "gone") return "gone";
  return db.transaction(async (tx): Promise<"done"> => {
    const row = await rowOf(tx, target, { lock: true });
    if (!row || row.state !== "agreed") return "done";
    await withdraw(tx, row, { kind: "withdrawal", at: now.toISOString(), via: "page", ip: request.ip?.slice(0, 64) ?? null, user_agent: request.userAgent?.slice(0, 400) ?? null }, now);
    await writeAudit(tx, { actor: { type: "system" }, action: "testimonial.withdrawn", targetType: "testimonial", targetId: row.id, meta: { via: "page" } });
    return "done";
  });
}

async function withdraw(tx: Tx, row: TestimonialRow, withdrawal: TestimonialWithdrawal, now: Date): Promise<void> {
  await tx.update(testimonials).set({ state: "withdrawn", featured: false, evidence: appended(withdrawal), withdrawnAt: now, updatedAt: now }).where(eq(testimonials.id, row.id));
  const name = row.shownAs || row.authorName || "A customer";
  const { reachWords, withdrawnReach } = await import("./withdrawn");
  const body = reachWords(await withdrawnReach(tx, row, now));
  await tellManagers(tx, { topic: "feedback", tone: "warning", title: TESTIMONIAL_COPY.bell(name), ...(body ? { body } : {}), href: `/reviews/testimonials/${row.id}`, groupKey: `testimonial:${row.id}` });
}

/**
 * One per answer. A later Send never re-agrees it (new words are not quoted) and never gives again words that were
 * withdrawn. Called in the answer's transaction.
 */
export async function quoteFromAnswer(
  tx: Tx,
  a: { answerId: string; contactId: string; campaignId: string; comment: string; quote: { on: boolean; name?: unknown; nameAs?: unknown; detail?: unknown } | undefined; wording: string; request: RequestFacts; now: Date },
): Promise<void> {
  const [existing] = await tx.select().from(testimonials).where(eq(testimonials.surveyAnswerId, a.answerId)).for("update").limit(1);
  // Agreed once: never again, never rewritten, and taken back only on its own page.
  if (existing || !a.quote?.on || !a.comment) return;
  const page = await ownPage(tx);
  if (!page) return;
  // None typed, none shown: the page never fills one in.
  const name = line(a.quote.name, TESTIMONIAL_LIMITS.name);
  const nameAs = !name ? "none" : NAME_AS.includes(a.quote.nameAs as NameAs) ? (a.quote.nameAs as NameAs) : "full";
  // A quote is never cut (the two limits are one).
  const text = cutWhole(a.comment, TESTIMONIAL_LIMITS.text);
  const fields = { text, wordsKey: wordsKeyOf(text), authorName: name, nameAs, shownAs: shownAsOf(name, nameAs), authorDetail: line(a.quote.detail, TESTIMONIAL_LIMITS.detail) };
  // Exactly as the customer saw it.
  const agreement = clickEvidence(a.wording, fields, "survey", a.request, a.now);
  const id = newId("tsm");
  await tx.insert(testimonials).values({ id, ...fields, contactId: a.contactId, campaignId: a.campaignId, surveyAnswerId: a.answerId, source: "survey", state: "agreed", evidence: [agreement], agreedAt: a.now });
  await writeAudit(tx, { actor: { type: "system" }, action: "testimonial.agreed", targetType: "testimonial", targetId: id, meta: { via: "survey" } });
  await testimonialAgreed(tx, id, "survey", a.now);
}

/**
 * Only a person we know, who kept their name on the answer, is offered it; no name is shown. Nothing about the
 * browser is kept with the agreement.
 */
export async function quoteFromWebAnswer(tx: Tx, a: { answerId: string; contactId: string; comment: string; wording: string; now: Date }): Promise<void> {
  const [existing] = await tx.select({ id: testimonials.id }).from(testimonials).where(eq(testimonials.surveyWebAnswerId, a.answerId)).for("update").limit(1);
  if (existing || !a.comment || !(await ownPage(tx))) return;
  const text = cutWhole(a.comment, TESTIMONIAL_LIMITS.text);
  const fields = { text, wordsKey: wordsKeyOf(text), authorName: "", nameAs: "none" as const, shownAs: shownAsOf("", "none"), authorDetail: "" };
  const agreement = clickEvidence(a.wording, fields, "survey", { ip: null, userAgent: null }, a.now);
  const id = newId("tsm");
  await tx.insert(testimonials).values({ id, ...fields, contactId: a.contactId, surveyWebAnswerId: a.answerId, source: "survey", state: "agreed", evidence: [agreement], agreedAt: a.now });
  await writeAudit(tx, { actor: { type: "system" }, action: "testimonial.agreed", targetType: "testimonial", targetId: id, meta: { via: "survey" } });
}

export async function answerWords(dbx: DbOrTx, answerId: string | null): Promise<{ state: "agreed" | "withdrawn"; at: Date; link: string } | null> {
  if (!answerId) return null;
  const [row] = await dbx.select().from(testimonials).where(eq(testimonials.surveyAnswerId, answerId)).limit(1);
  if (!row || row.state === "waiting") return null;
  return { state: row.state, at: (row.state === "agreed" ? row.agreedAt : row.withdrawnAt) ?? row.updatedAt, link: lastingPath(row.id) };
}

export const lastingPath = (id: string): string => `/t/${agreementToken(id)}`;

export interface AddInput {
  text: unknown;
  authorName: unknown;
  detail?: unknown;
  contactId?: unknown;
  nameAs?: unknown;
  source?: Extract<TestimonialSource, "added" | "call" | "meeting">;
  material?: { id: string; title: string; at: Date | null; lineT?: number | null; speakerEmail?: string | null };
}

export async function addTestimonial(db: Db, by: User, input: AddInput): Promise<Refused | TestimonialRow> {
  if (!(await ownPage(db))) return { error: TESTIMONIAL_REFUSE.noOwnPage };
  const text = cleanWords(input.text, 10_000);
  if (!text) return { error: TESTIMONIAL_REFUSE.textEmpty };
  if (text.length > TESTIMONIAL_LIMITS.text) return { error: TESTIMONIAL_REFUSE.textLong };
  const name = line(input.authorName, 10_000);
  if (!name) return { error: TESTIMONIAL_REFUSE.nameEmpty };
  if (name.length > TESTIMONIAL_LIMITS.name) return { error: TESTIMONIAL_REFUSE.nameLong };
  const detail = line(input.detail, 10_000);
  if (detail.length > TESTIMONIAL_LIMITS.detail) return { error: TESTIMONIAL_REFUSE.detailLong };
  const nameAs = input.nameAs === undefined || input.nameAs === "" ? "full" : input.nameAs;
  if (!NAME_AS.includes(nameAs as NameAs)) return { error: TESTIMONIAL_REFUSE.nameAs };
  let contactId: string | null = null;
  if (input.contactId !== undefined && input.contactId !== null && input.contactId !== "") {
    const [c] = typeof input.contactId === "string" ? await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, input.contactId)).limit(1) : [];
    if (!c) return { error: TESTIMONIAL_REFUSE.contactGone };
    contactId = c.id;
  }
  const m = input.material;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(testimonials)
      .values({
        id: newId("tsm"),
        contactId,
        source: input.source ?? "added",
        text,
        wordsKey: wordsKeyOf(text),
        authorName: name,
        nameAs: nameAs as NameAs,
        shownAs: shownAsOf(name, nameAs as NameAs),
        authorDetail: detail,
        state: "waiting",
        createdBy: by.id,
        ...(m ? { materialId: m.id, materialTitle: cutWhole(m.title, 300), materialAt: m.at, lineT: m.lineT ?? null, speakerEmail: m.speakerEmail?.trim().toLowerCase() || null } : {}),
      })
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "testimonial.added", targetType: "testimonial", targetId: row!.id, meta: { source: row!.source } });
    return row!;
  });
}

export interface UpdateInput {
  featured?: unknown;
  text?: unknown;
  authorName?: unknown;
  detail?: unknown;
  nameAs?: unknown;
}

/** Only an agreed one may be featured; the words and name change only while it waits. */
export async function updateTestimonial(db: Db, by: User, id: string, input: UpdateInput): Promise<Refused | TestimonialRow> {
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(testimonials).where(eq(testimonials.id, id)).for("update").limit(1);
    if (!t) return { error: TESTIMONIAL_REFUSE.notFound };
    const set: Partial<TestimonialRow> = {};
    const wordsChange = [input.text, input.authorName, input.detail, input.nameAs].some((v) => v !== undefined);
    if (wordsChange) {
      if (t.state !== "waiting") return { error: t.state === "withdrawn" ? TESTIMONIAL_REFUSE.withdrawn : TESTIMONIAL_REFUSE.wordsAgreed };
      if (input.text !== undefined) {
        const text = cleanWords(input.text, 10_000);
        if (!text) return { error: TESTIMONIAL_REFUSE.textEmpty };
        if (text.length > TESTIMONIAL_LIMITS.text) return { error: TESTIMONIAL_REFUSE.textLong };
        Object.assign(set, { text, wordsKey: wordsKeyOf(text) });
      }
      const name = input.authorName !== undefined ? line(input.authorName, 10_000) : t.authorName;
      if (!name) return { error: TESTIMONIAL_REFUSE.nameEmpty };
      if (name.length > TESTIMONIAL_LIMITS.name) return { error: TESTIMONIAL_REFUSE.nameLong };
      const nameAs = input.nameAs !== undefined ? input.nameAs : t.nameAs;
      if (!NAME_AS.includes(nameAs as NameAs)) return { error: TESTIMONIAL_REFUSE.nameAs };
      if (input.detail !== undefined) {
        const detail = line(input.detail, 10_000);
        if (detail.length > TESTIMONIAL_LIMITS.detail) return { error: TESTIMONIAL_REFUSE.detailLong };
        set.authorDetail = detail;
      }
      Object.assign(set, { authorName: name, nameAs: nameAs as NameAs, shownAs: shownAsOf(name, nameAs as NameAs) });
    }
    if (input.featured !== undefined) {
      const on = input.featured === true || input.featured === "true" || input.featured === "on";
      if (on && t.state !== "agreed") return { error: TESTIMONIAL_REFUSE.featureNotAgreed };
      set.featured = on;
    }
    const changed = (Object.keys(set) as Array<keyof TestimonialRow>).filter((k) => set[k] !== t[k]);
    if (changed.length === 0) return t;
    // A release out for signature locks the name and detail: the customer signs what they were shown. A change of words
    // voids the release.
    if (changed.some((k) => k === "authorName" || k === "nameAs" || k === "shownAs" || k === "authorDetail")) {
      const [out] = await tx.select({ id: testimonialReleases.id }).from(testimonialReleases).where(and(eq(testimonialReleases.testimonialId, id), inArray(testimonialReleases.state, ["sending", "sent"]))).limit(1);
      if (out) return { error: TESTIMONIAL_REFUSE.releaseOut };
    }
    const [row] = await tx.update(testimonials).set({ ...set, updatedAt: new Date() }).where(eq(testimonials.id, id)).returning();
    if (changed.includes("featured")) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: set.featured ? "testimonial.featured" : "testimonial.unfeatured", targetType: "testimonial", targetId: id });
    if (changed.some((k) => k !== "featured")) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "testimonial.edited", targetType: "testimonial", targetId: id, meta: { fields: changed.filter((k) => k !== "featured").join(",") } });
    return row!;
  });
}

export async function withdrawTestimonial(db: Db, by: User, id: string, input: { note?: unknown }, now: Date = new Date()): Promise<Refused | TestimonialRow> {
  const note = typeof input.note === "string" ? input.note.replace(/\s+/g, " ").trim() : "";
  if (!note) return { error: TESTIMONIAL_REFUSE.noteNeeded };
  if (note.length > TESTIMONIAL_LIMITS.note) return { error: TESTIMONIAL_REFUSE.noteLong };
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(testimonials).where(eq(testimonials.id, id)).for("update").limit(1);
    if (!t) return { error: TESTIMONIAL_REFUSE.notFound };
    if (t.state === "withdrawn") return t;
    await withdraw(tx, t, { kind: "withdrawal", at: now.toISOString(), via: "member", by: by.id, note }, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "testimonial.withdrawn", targetType: "testimonial", targetId: id, meta: { via: "member" } });
    return (await tx.select().from(testimonials).where(eq(testimonials.id, id)).limit(1))[0]!;
  });
}

/**
 * A person's act on the testimonial's page only, never an agent's or a tool's. Withdrawn words stay withdrawn; a
 * release out for signature is agreed by signing.
 */
export async function markQuotable(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | TestimonialRow> {
  if (by.kind !== "person") return { error: TESTIMONIAL_REFUSE.tickPerson };
  const { getStudioSettings } = await import("@/lib/studio/settings");
  if ((await getStudioSettings(db)).quotesNeedRelease) return { error: TESTIMONIAL_REFUSE.tickNeedsRelease };
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(testimonials).where(eq(testimonials.id, id)).for("update").limit(1);
    if (!t) return { error: TESTIMONIAL_REFUSE.notFound };
    if (t.state === "withdrawn") return { error: TESTIMONIAL_REFUSE.tickWithdrawn };
    if (t.state === "agreed") return t;
    if (await releaseOutFor(tx, id)) return { error: TESTIMONIAL_REFUSE.tickSigning };
    const agreement: PersonAgreement = { kind: "person", by: by.id, by_name: by.name, wording: TESTIMONIAL_COPY.tickWording, text: t.text, shown_as: t.shownAs, detail: t.authorDetail, at: now.toISOString() };
    const [row] = await tx.update(testimonials).set({ state: "agreed", featured: false, evidence: appended(agreement), agreedAt: now, updatedAt: now }).where(eq(testimonials.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "testimonial.marked_quotable", targetType: "testimonial", targetId: id, meta: {} });
    return row!;
  });
}

/** Never in a tool's answer. */
export const agreementLink = (id: string): string => agreementUrl(id);

export type TestimonialFilter = "agreed" | "featured" | "waiting" | "withdrawn" | "all";

export async function listTestimonials(dbx: DbOrTx, opts: { filter?: TestimonialFilter; contactId?: string; after?: string | null; limit?: number } = {}): Promise<{ rows: QuotedRow[]; next: string | null }> {
  const limit = clampLimit(opts.limit, { fallback: 50, max: 200 });
  const where: SQL[] = [];
  const f = opts.filter ?? "all";
  if (f === "featured") where.push(eq(testimonials.featured, true));
  else if (f !== "all") where.push(eq(testimonials.state, f as TestimonialState));
  if (opts.contactId) where.push(eq(testimonials.contactId, opts.contactId));
  const at = opts.after ? decodeCursor(opts.after) : null;
  if (at) where.push(or(lt(testimonials.updatedAt, at.at), and(eq(testimonials.updatedAt, at.at), lt(testimonials.id, at.id)))!);
  const rows = await dbx.select(withContact).from(testimonials).leftJoin(contacts, ITS_CONTACT).where(and(...where)).orderBy(desc(testimonials.updatedAt), desc(testimonials.id)).limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { rows: page, next: rows.length > limit && last ? encodeCursor(last.updatedAt, last.id) : null };
}

export async function getTestimonial(dbx: DbOrTx, id: string): Promise<QuotedRow | null> {
  if (typeof id !== "string" || !id) return null;
  return (await dbx.select(withContact).from(testimonials).leftJoin(contacts, ITS_CONTACT).where(eq(testimonials.id, id)).limit(1))[0] ?? null;
}

export async function testimonialsById(dbx: DbOrTx, ids: string[]): Promise<Map<string, QuotedRow>> {
  if (ids.length === 0) return new Map();
  return new Map((await dbx.select(withContact).from(testimonials).leftJoin(contacts, ITS_CONTACT).where(inArray(testimonials.id, ids))).map((t) => [t.id, t]));
}

/** Not agreed, or agreed but its contact archived. `archived` says which. */
export async function notAgreed(dbx: DbOrTx): Promise<Array<Pick<TestimonialRow, "id" | "wordsKey" | "shownAs" | "authorName" | "text"> & { archived: boolean }>> {
  return dbx
    .select({ id: testimonials.id, wordsKey: testimonials.wordsKey, shownAs: testimonials.shownAs, authorName: testimonials.authorName, text: testimonials.text, archived: sql<boolean>`(${testimonials.state} = 'agreed')` })
    .from(testimonials)
    .leftJoin(contacts, ITS_CONTACT)
    .where(or(ne(testimonials.state, "agreed"), isNotNull(contacts.archivedAt)));
}
