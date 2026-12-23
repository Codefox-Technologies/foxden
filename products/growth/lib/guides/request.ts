import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { isEmail, EMAIL_MAX, normalizeEmail } from "@/lib/audience/email";
import { liveSuppressions } from "@/lib/audience/suppressions";
import { recordAdsPermission } from "@/lib/paid/permission";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { contacts, guideRequests, guides, pageDomains, pages, pageVersions, type GuideNotMailable, type GuideVia, type GuideViaKind } from "@/lib/db/schema";
import { getForm } from "@/lib/forms/forms";
import { formIsLive } from "@/lib/forms/held-changes";
import { confirmationCanGo, liveTopicsOf, recordSignup, value } from "@/lib/forms/signup";
import { postShowingGuide } from "@/lib/blog/showing";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { tellManagers } from "@/lib/notifications/tell";
import { growthHost } from "@/lib/pages/domains";
import { pageAddress } from "@/lib/pages/pages";
import { burstOver, CAPTCHA_FIELD, captchaOn, captchaPublic, GUIDE_GUARDS, honeypotName, readStartStamp, verifyCaptcha } from "./guards";
import type { GuideRow } from "./guides";
import { takesRequests } from "./switched-off";
import { decoyDownloadToken, pageDownloadToken } from "./tokens";
import { GUIDE_COPY, GUIDE_DEFAULTS, GUIDE_REQUEST_COPY, GUIDE_REQUEST_LIMITS, guideMailHeldTitle } from "./words";
import { keepNoesOnNewContacts } from "@/lib/audience/erased-noes";
import { emitGrowthEvent } from "@/lib/outgoing-events/emit";
import { guideRequested } from "@/lib/outgoing-events/feedback";

/**
 * THE ANSWER NEVER SAYS WHAT GROWTH KNOWS ABOUT AN ADDRESS: new, subscribed, on the do-not-mail list or asked
 * already, the visitor reads the guide's own words, and the mail goes from the worker. A machine (a filled honeypot,
 * a post too fast) is answered as done, nothing kept or sent.
 * A new contact holds only the address: what was typed waits on the request until the person downloads. An unticked
 * box records nothing.
 */

export const GUIDE_JOIN_FIELD = "join";

const ASKED = ["first_name", "last_name", "company"] as const;

export type GuideAnswer =
  /** Offered at once when the guide is delivered by email and on the page. */
  | { kind: "done"; message: string; download: string | null }
  | { kind: "invalid"; errors: Record<string, string> }
  | { kind: "captcha" }
  | { kind: "closed" }
  | { kind: "archived" };

export interface GuideRequestInput {
  values: FormData;
  via: GuideVia;
  ip: string | null;
  userAgent: string | null;
  /** A no to ads, as a form's sign-up records. */
  gpc?: boolean;
  /**
   * The remembered browser's `_gv` (already under the route's rule) and paid's `ads_*` fields, as a form's post carries
   * them.
   */
  carried?: ReadonlyArray<[string, string]>;
}

export function carriedFields(values: FormData): Array<[string, string]> {
  return [...values.entries()].filter((e): e is [string, string] => typeof e[1] === "string" && (e[0] === "_gv" || /^ads_[a-z_]{1,20}$/.test(e[0])));
}

interface ReadRequest {
  email: string;
  answers: Record<string, string>;
  join: boolean;
}

/** One guide by its public key, or null. */
export async function guideByKey(dbx: DbOrTx, key: string): Promise<GuideRow | null> {
  if (!/^[a-z0-9]{6,20}$/.test(key)) return null;
  const [row] = await dbx.select().from(guides).where(eq(guides.publicKey, key)).limit(1);
  return row ?? null;
}

export function readGuideRequest(guide: Pick<GuideRow, "fields" | "formId" | "newsletterAsk">, values: FormData): ReadRequest | { errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const email = value(values, "email");
  if (!email || email.length > EMAIL_MAX || !isEmail(email)) errors.email = GUIDE_REQUEST_COPY.emailError;
  const answers: Record<string, string> = {};
  for (const f of guide.fields) {
    if (!(ASKED as readonly string[]).includes(f.field)) continue;
    const given = value(values, f.field).replace(/\s+/g, " ");
    if (given.length > GUIDE_REQUEST_LIMITS.answer) errors[f.field] = GUIDE_REQUEST_COPY.tooLong;
    else if (!given && f.required) errors[f.field] = GUIDE_REQUEST_COPY.required;
    else if (given) answers[f.field] = given;
  }
  if (Object.keys(errors).length) return { errors };
  // Asked separately, only a tick joins.
  return { email, answers, join: guide.formId !== null && (guide.newsletterAsk !== "box" || value(values, GUIDE_JOIN_FIELD) !== "") };
}

function done(guide: Pick<GuideRow, "afterMessage" | "delivery">, token: string | null): GuideAnswer {
  return { kind: "done", message: guide.afterMessage || GUIDE_DEFAULTS.after, download: guide.delivery === "both" && token ? `/d/${token}` : null };
}

/**
 * `done` alike for every address; the other answers depend on what was typed and on the guide, never on what Growth
 * knows.
 */
export async function requestGuide(db: Db, guide: GuideRow, input: GuideRequestInput, now: Date = new Date()): Promise<GuideAnswer> {
  if (guide.archivedAt) return { kind: "archived" };
  if (!takesRequests(guide)) return { kind: "closed" };
  // By email only, and no mail can go: the guide takes no request it cannot deliver.
  if (guide.delivery === "email" && !(await confirmationCanGo(db))) return { kind: "closed" };
  const read = readGuideRequest(guide, input.values);
  if ("errors" in read) return { kind: "invalid", errors: read.errors };

  const trap = value(input.values, honeypotName(guide.id)) !== "";
  const started = readStartStamp(guide.id, input.values.get("started"));
  const quick = started === null || now.getTime() - started < GUIDE_GUARDS.minFillMs;
  const flooding = burstOver(guide.id, trap || quick);
  if (flooding && captchaPublic() && !captchaOn(guide, now)) {
    await db.update(guides).set({ captchaUntil: new Date(now.getTime() + GUIDE_GUARDS.captchaForMs) }).where(eq(guides.id, guide.id));
  }
  // No captcha keys: a burst holds the guide's emails instead, so a flood of addresses cannot turn the company's domain
  // into a list-bomber. The managers hear once.
  if (flooding && !captchaPublic()) await holdGuideMail(db, guide, now);
  const held = (guide.mailHeldUntil !== null && guide.mailHeldUntil.getTime() > now.getTime()) || (flooding && !captchaPublic());
  // A machine: answered as a request, and nothing kept or sent.
  if (trap || quick) return done(guide, decoyDownloadToken());
  if (captchaOn(guide, now)) {
    const provider = captchaPublic()!.provider;
    if (!(await verifyCaptcha(value(input.values, CAPTCHA_FIELD[provider])))) return { kind: "captcha" };
  }
  const kept = await recordGuideRequest(db, guide, read, { ...input, held, carried: input.carried ?? carriedFields(input.values) }, now);
  // A repeat answers no link, never the earlier request's.
  return done(guide, kept.kept ? pageDownloadToken(kept.requestId) : null);
}

async function holdGuideMail(db: Db, guide: GuideRow, now: Date): Promise<void> {
  const until = new Date(now.getTime() + GUIDE_GUARDS.burst.windowMs);
  await db.transaction(async (tx) => {
    const [started] = await tx
      .update(guides)
      .set({ mailHeldUntil: until })
      .where(and(eq(guides.id, guide.id), sql`(${guides.mailHeldUntil} IS NULL OR ${guides.mailHeldUntil} <= ${now.toISOString()}::timestamptz)`))
      .returning({ id: guides.id });
    if (!started) {
      await tx.update(guides).set({ mailHeldUntil: until }).where(eq(guides.id, guide.id));
      return;
    }
    await tellManagers(tx, { topic: "trouble", tone: "warning", title: guideMailHeldTitle(guide.name), href: `/guides/${guide.id}`, groupKey: `guide-held:${guide.id}` });
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * One transaction. A repeat (the same address within ten minutes, or a fourth email in a day) keeps nothing and
 * answers the request it repeats. `held`: kept, not mailed.
 */
export async function recordGuideRequest(
  db: Db,
  guide: GuideRow,
  read: ReadRequest,
  input: Omit<GuideRequestInput, "values"> & { held?: boolean },
  now: Date = new Date(),
): Promise<{ requestId: string; kept: boolean }> {
  return db.transaction(async (tx) => {
    const normalized = normalizeEmail(read.email);
    // The address alone: what was typed waits on the request until the person downloads.
    const made = (await tx.insert(contacts).values({ id: newId("con"), email: read.email, normalizedEmail: normalized, source: "guide", sourceDetail: guide.id }).onConflictDoNothing().returning({ id: contacts.id })).length > 0;
    const [contact] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.normalizedEmail, normalized)).for("update").limit(1);
    if (!contact) throw new Error("guides: the contact was neither made nor found");
    // An erased person's noes, kept at the address, come back with a contact made again for it.
    if (made) await keepNoesOnNewContacts(tx, [{ id: contact.id, email: normalized }]);
    if (made) await emitGrowthEvent(tx, "growth.contact.created", { ref: `con:${contact.id}`, contact: { id: contact.id, email: normalized, fennecId: null }, subject: {}, data: { via: "guide" }, now });

    // A burst's held request does not count: asking again once it has passed sends it.
    const recent = (
      await tx
        .select({ id: guideRequests.id, createdAt: guideRequests.createdAt, state: guideRequests.state, notMailable: guideRequests.notMailable, signupId: guideRequests.signupId })
        .from(guideRequests)
        .where(and(eq(guideRequests.contactId, contact.id), eq(guideRequests.guideId, guide.id), gt(guideRequests.createdAt, new Date(now.getTime() - DAY_MS))))
        .orderBy(desc(guideRequests.createdAt))
    ).filter((r) => !(r.state === "not_mailable" && r.notMailable === "held"));
    const last = recent[0];
    if (last && (now.getTime() - last.createdAt.getTime() < GUIDE_REQUEST_LIMITS.repeatMinutes * 60_000 || recent.length >= GUIDE_REQUEST_LIMITS.perDay)) {
      // A box ticked only on the repeat is kept; its confirmation is the form's own email, since no delivery goes for a
      // repeat.
      if (read.join && !last.signupId) {
        const joined = await joinTopics(tx, guide, read, input, { made: false, confirmMail: "self" });
        if (joined) await tx.update(guideRequests).set({ signupId: joined }).where(eq(guideRequests.id, last.id));
        else await gpcNo(tx, guide, contact.id, input);
      } else await gpcNo(tx, guide, contact.id, input);
      return { requestId: last.id, kept: false };
    }

    const signupId = read.join ? await joinTopics(tx, guide, read, input, { made, confirmMail: "caller" }) : null;
    // A sign-up records the browser's no through the form's own hooks; a request that joins nothing records it here.
    if (!signupId) await gpcNo(tx, guide, contact.id, input);
    const [file] = await tx.select({ fileId: guides.fileId }).from(guides).where(eq(guides.id, guide.id)).limit(1);
    if (!file?.fileId) throw new Error("guides: a request for a guide with no file");
    const reason = (await liveSuppressions(tx, [normalized])).get(normalized) ?? null;
    // An unsubscribe from topics still gets the guide it asked for: it is not marketing.
    const block: GuideNotMailable | null = reason && reason !== "unsubscribed" ? reason : input.held ? "held" : null;
    const id = newId("grq");
    await tx.insert(guideRequests).values({
      id,
      guideId: guide.id,
      contactId: contact.id,
      fileId: file.fileId,
      via: input.via,
      signupId,
      answers: read.answers,
      state: block ? "not_mailable" : "queued",
      notMailable: block,
      createdAt: now,
    });
    if (!block) await enqueueJob(tx, "guides.deliver", { requestId: id }, { idempotencyKey: `guides.deliver:${id}` });
    await guideRequested(tx, { requestId: id, contactId: contact.id, guide, now });
    return { requestId: id, kept: true };
  });
}

/**
 * Its confirmation rides in the guide's email. A form that is no longer live, or whose own fields this request does
 * not fill, records nothing: the guide goes whatever the box says.
 */
async function joinTopics(tx: Tx, guide: GuideRow, read: ReadRequest, input: Omit<GuideRequestInput, "values"> & { held?: boolean }, opts: { made: boolean; confirmMail: "self" | "caller" }): Promise<string | null> {
  const form = guide.formId ? await getForm(tx, guide.formId) : null;
  if (!form || !formIsLive(form)) return null;
  const values = new FormData();
  values.set("email", read.email);
  values.set("consent", "yes");
  for (const t of await liveTopicsOf(tx, form)) values.append("topic", t.id);
  for (const f of form.fields) if (f.field !== "attribute" && read.answers[f.field]) values.set(f.field, read.answers[f.field]!);
  // The sign-up's hooks decide what they keep, as for a form.
  for (const [k, v] of input.carried ?? []) values.append(k, v);
  const host = input.via.kind === "script" || input.via.kind === "popup" ? input.via.host : undefined;
  // The words the person read: the line beside the button, or the form's own when asked separately.
  const wording = guide.newsletterAsk === "box" ? undefined : GUIDE_COPY.alsoGet((await liveTopicsOf(tx, form)).map((t) => t.name));
  const answer = await recordSignup(tx, form, { values, ip: input.ip, userAgent: input.userAgent, page: input.via.kind, held: input.held ?? false, confirmMail: opts.confirmMail, contactMadeByCaller: opts.made, gpc: input.gpc === true, ...(host ? { host } : {}), ...(wording ? { wording } : {}) });
  return answer.kind === "done" ? (answer.signupId ?? null) : null;
}

/** A browser's Global Privacy Control is a no to ads, recorded at once. */
async function gpcNo(tx: Tx, guide: Pick<GuideRow, "id">, contactId: string, input: { gpc?: boolean }): Promise<void> {
  if (input.gpc) await recordAdsPermission(tx, [{ contactId, answer: "no", source: "gpc", evidence: { guide_id: guide.id } }]);
}

/**
 * The page's own address and the block are all a request's answer may lead back to; null for a draft or an archived
 * page.
 */
export async function pageShowingGuide(dbx: DbOrTx, pageId: unknown, guideId: string): Promise<{ pageId: string; address: string; host: string; blockId: string } | null> {
  if (typeof pageId !== "string" || !/^pag_[0-9A-Za-z]{16}$/.test(pageId)) return null;
  const [row] = await dbx
    .select({ page: { id: pages.id, slug: pages.slug, isHome: pages.isHome }, host: pageDomains.host, document: pageVersions.document })
    .from(pages)
    .innerJoin(pageVersions, eq(pageVersions.id, pages.liveVersionId))
    .leftJoin(pageDomains, and(eq(pageDomains.id, pages.domainId), isNull(pageDomains.removedAt)))
    .where(and(eq(pages.id, pageId), isNull(pages.archivedAt)))
    .limit(1);
  if (!row) return null;
  // A guide block sits at the top level of a page, never in a column.
  const block = row.document.blocks.find((b) => b.type === "guide" && b.guideId === guideId);
  if (!block) return null;
  return { pageId: row.page.id, address: pageAddress(row.page, row.host ? { host: row.host } : null), host: row.host ?? growthHost(), blockId: block.id };
}

/** The company's own site (script, pop-up) is its door's to say. `back` is only ever a page's or a post's own address. */
export async function viaOf(dbx: DbOrTx, guide: Pick<GuideRow, "id">, values: FormData, origin: string | null, kind: GuideViaKind = "page"): Promise<{ via: GuideVia; back: { address: string; blockId: string } | null }> {
  const page = values.has("page") ? await pageShowingGuide(dbx, values.get("page"), guide.id) : null;
  if (page) return { via: { kind: "page", id: page.pageId, host: page.host }, back: { address: page.address, blockId: page.blockId } };
  const post = values.has("post") ? await postShowingGuide(dbx, values.get("post"), guide.id) : null;
  if (post) return { via: { kind: "post", id: post.postId, host: post.host }, back: { address: post.address, blockId: post.blockId } };
  let host = growthHost();
  try {
    if (origin) host = new URL(origin).hostname.toLowerCase();
  } catch {
    // Not an address: Growth's own host.
  }
  return { via: { kind, host }, back: null };
}
