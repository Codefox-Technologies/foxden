import { isEmailAddress } from "@codefox/shared/email/address.ts";
import { and, desc, eq, isNull, sql as dsql } from "drizzle-orm";
import { evaluate, UTM_KEYS, type Answers, type FormDefinition } from "@codefoxai/pampas-core";
import { env } from "@/lib/config/env";
import { publicFormTitle } from "@/lib/forms/public-payload";
import { db } from "@/lib/db/client";
import { files, forms, formVersions, instanceSettings, recipients, responses, type Recipient, type RespondentSession, type ResponseMeta } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { mintToken, hashToken } from "./tokens";
import { verifyPasswordProof } from "./password-gate";
import { loadPublished, type FormRow } from "@/lib/forms/service";
import { closedState, submittedResponseCount } from "@/lib/forms/closing";
import { advanceRecipientStatus, RECIPIENT_STATUS_ORDER, type RecipientStatus } from "@/lib/recipients/service";
import { enqueueRecipientDeliveries, type RecipientEvent } from "@/lib/destinations/enqueue";
import { GROWTH_CONTEXT_PARAM } from "@codefox/shared/contracts/pampas-growth.ts";
import { growthDestinationOf, growthMetaOf, verifyGrowthContext, withoutFields } from "@/lib/growth/context";
import { reservedHidden, shownHidden } from "@/lib/responses/hidden";
import { deriveRecipientResumeToken } from "@/lib/recipients/tokens";
import { sessionForRequest } from "@/lib/recipients/session";
import { renderResumeEmail, sendRespondentEmail } from "@/lib/email/respondent";
import { isDisposableEmail } from "@/lib/anti-spam/signals";
import { rateLimit } from "@codefox/shared/http/rate-limit";
import { orgName } from "@/lib/config/org";

/**
 * `responses.meta` is typed as `ResponseMeta` (device/timing bookkeeping), but
 * Plan 1 also parks draft answers and the eventual submit outcome there —
 * draft answers live in `meta.draftAnswers` until submit turns them into
 * answers rows. This is the single place that casts past that typing, so the
 * cast isn't scattered as `as never` across drafts.ts/submit.ts.
 */
export function metaWith(meta: ResponseMeta, patch: Record<string, unknown>): ResponseMeta {
  return { ...meta, ...patch } as ResponseMeta;
}

/** Drop the draftAnswers scratch field from meta once a response has submitted. */
export function stripDraft(meta: ResponseMeta): ResponseMeta {
  const { draftAnswers: _draftAnswers, ...rest } = meta as unknown as Record<string, unknown> & { draftAnswers?: unknown };
  return rest as ResponseMeta;
}

type CreateDraftResult =
  | { error: "form_not_found" | "form_closed" | "version_withdrawn" | "version_changed" | "password_required" }
  | { resumeToken: string; responseId: string; versionNumber: number; startedAt: string; testMode: boolean };

/** Shared by createDraft/createRecipientDraft: the published version, provided the form is open and the version live. */
async function openPublished(formKey: string): Promise<{ error: "form_not_found" | "form_closed" | "version_withdrawn" } | { pub: NonNullable<Awaited<ReturnType<typeof loadPublished>>> }> {
  const pub = await loadPublished(formKey);
  if (!pub) return { error: "form_not_found" as const };
  if (closedState(pub.form.status, pub.version.definition, await submittedResponseCount(pub.form.id), new Date(), pub.version.withdrawnAt).closed) return { error: "form_closed" as const };
  return { pub };
}

function filterHidden(def: FormDefinition, hidden: Record<string, string>, reserved: Record<string, string> = {}): Record<string, string> {
  const declared = Object.fromEntries(Object.entries(hidden).filter(([k, v]) => def.hiddenFields.includes(k) && typeof v === "string" && v.length <= 500));
  // Keys a destination reserves for itself (`lib/responses/hidden.ts`), under the declared ones.
  return { ...reserved, ...declared };
}

function filterUtm(def: FormDefinition, utm: Record<string, string>): Record<string, string> {
  return def.settings.captureUtm ? Object.fromEntries(Object.entries(utm).filter(([k, v]) => (UTM_KEYS as readonly string[]).includes(k) && typeof v === "string" && v.length <= 500)) : {};
}

// Explicit return type: without it, TS's inferred union of the differently-shaped
// return statements below pads every branch with the other branches' keys as
// `?: undefined`, which defeats `"error" in result` narrowing at call sites.
export async function createDraft(input: { formKey: string; hidden: Record<string, string>; utm: Record<string, string>; forceTestMode?: boolean; pw?: string; version?: number }): Promise<CreateDraftResult> {
  const g = await openPublished(input.formKey);
  if ("error" in g) return g;
  const { pub } = g;
  // The draft is pinned to the version the respondent is looking at, never a newer one published since the page
  // loaded: answers to one version's questions are never recorded against another's.
  if (input.version !== undefined && input.version !== pub.version.number) return { error: "version_changed" as const };
  const def = pub.version.definition;
  // Gate only NEW access: saveDraft/submit stay ungated — an existing draft proves access,
  // and stays submittable even after the password changes (same philosophy as closing).
  if (pub.form.passwordHash && !verifyPasswordProof(input.pw, pub.form.id, pub.form.passwordHash)) return { error: "password_required" as const };
  const hidden = filterHidden(def, input.hidden, await reservedHidden(pub.form.id, input.hidden));
  // Growth's context token rides in `hidden` under `gc` from the hosted address; it is read again here, and what this
  // finds is what the response keeps (an absent or bad one is no error: the whole form, no context). On a form with a
  // Growth destination `gc` is that token, never a person's own hidden value.
  const growthConfig = await growthDestinationOf(pub.form.id);
  const growth = verifyGrowthContext(growthConfig, pub.form, def, input.hidden[GROWTH_CONTEXT_PARAM]);
  if (growthConfig) delete hidden[GROWTH_CONTEXT_PARAM];
  const utm = filterUtm(def, input.utm);
  const { token, hash } = mintToken();
  const id = newId("rsp");
  const startedAt = new Date();
  const testMode = pub.form.testMode || input.forceTestMode === true;
  await db.insert(responses).values({ id, formId: pub.form.id, versionId: pub.version.id, resumeTokenHash: hash, hidden, utm, currentPage: def.pages[0].id, startedAt, testMode, meta: {
    startedAt: startedAt.toISOString(),
    ...(growth ? { growth } : {}),
  } });
  return { resumeToken: token, responseId: id, versionNumber: pub.version.number, startedAt: startedAt.toISOString(), testMode };
}

/** Hash-probe a /r/{token} recipient token; joined form. Null on any miss (uniform 404 upstream). */
export async function loadRecipientByToken(token: string): Promise<{ recipient: Recipient; form: FormRow } | null> {
  const [row] = await db
    .select({ recipient: recipients, form: forms })
    .from(recipients)
    .innerJoin(forms, eq(forms.id, recipients.formId))
    .where(eq(recipients.tokenHash, hashToken(token)))
    .limit(1);
  return row ?? null;
}

/** Latest response for a recipient — the create-or-return probe, also the GET's singleUse link_used check. */
export async function latestRecipientResponse(recipientId: string) {
  const [row] = await db.select().from(responses).where(eq(responses.recipientId, recipientId)).orderBy(desc(responses.startedAt)).limit(1);
  return row ?? null;
}

/** §5/§6: the recipient's prefill entries matching PREFILLABLE fields' keys in the pinned definition. */
function recipientPrefill(recipient: Recipient, def: FormDefinition): Record<string, string> {
  const prefillable = new Set(def.fields.filter((f) => f.prefillable).map((f) => f.key));
  return Object.fromEntries(
    Object.entries(recipient.prefill ?? {}).filter(([k, v]) => prefillable.has(k) && typeof v === "string").map(([k, v]) => [k, v.slice(0, 500)]),
  );
}

/**
 * §6/§8: flip the recipient forward and, ONLY when a row actually flipped,
 * fan the matching recipient event out to subscribed webhooks — one
 * transaction, so a crash can't emit without the flip (or vice versa). A
 * resend/revisit advances nothing and therefore never re-fires.
 */
async function advanceAndEmit(recipientId: string, formId: string, to: "opened" | "started", now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const advanced = await advanceRecipientStatus(tx, recipientId, to, now);
    if (advanced) await enqueueRecipientDeliveries(tx, formId, recipientId, `recipient.${to}` satisfies RecipientEvent);
  });
}

/** The recipient's status after the drafts POST's forward-only created|sent → opened flip. */
function statusAfterOpened(status: string): string {
  const i = RECIPIENT_STATUS_ORDER.indexOf(status as RecipientStatus);
  return i >= 0 && i < RECIPIENT_STATUS_ORDER.indexOf("opened") ? "opened" : status;
}

// `existing` (beyond the brief's CreateDraftResult & { prefill?, recipientStatus? })
// carries create-vs-return to the route: 201 on a fresh draft, 200 on a returned one.
type CreateRecipientDraftResult =
  | { error: "form_not_found" | "form_closed" | "version_withdrawn" | "link_used" }
  | { resumeToken: string; responseId: string; versionNumber: number; startedAt: string; testMode: boolean; prefill: Record<string, string>; hidden: Record<string, string>; recipientStatus: string; existing: boolean };

/**
 * Create-or-return the recipient's draft (ruling 1: the resume token is
 * derived from the response id, so a repeat POST returns the same token).
 * Reuses createDraft's closing/withdrawn checks but SKIPS the password
 * gate (ruling 16: the recipient link is the credential). Pins the
 * CURRENT published version; flips created|sent → opened (forward-only).
 */
export async function createRecipientDraft(
  recipient: Recipient,
  form: FormRow,
  input: { hidden: Record<string, string>; utm: Record<string, string> },
  now = new Date(),
): Promise<CreateRecipientDraftResult> {
  const prior = await latestRecipientResponse(recipient.id);
  const [priorVersion] = prior?.status === "draft"
    ? await db.select().from(formVersions).where(eq(formVersions.id, prior.versionId)).limit(1)
    : [];
  // A draft pinned to a withdrawn version can never submit (version_withdrawn), so the
  // recipient starts again on the live version instead of being handed it back forever.
  if (prior?.status === "draft" && !priorVersion.withdrawnAt) {
    const version = priorVersion;
    await advanceAndEmit(recipient.id, recipient.formId, "opened", now);
    return {
      resumeToken: deriveRecipientResumeToken(prior.id),
      responseId: prior.id,
      versionNumber: version.number,
      startedAt: prior.startedAt.toISOString(),
      testMode: prior.testMode,
      prefill: recipientPrefill(recipient, version.definition),
      hidden: prior.hidden,
      recipientStatus: statusAfterOpened(recipient.status),
      existing: true,
    };
  }
  if (prior && recipient.singleUse && (prior.status === "submitted" || prior.status === "edited")) return { error: "link_used" as const };

  const g = await openPublished(form.key);
  if ("error" in g) return g;
  const { pub } = g;
  const def = pub.version.definition;
  // §5 hidden merge: the recipient's server-set prefill wins over the request's hidden values
  const hidden = filterHidden(def, input.hidden, await reservedHidden(pub.form.id, input.hidden));
  if (await growthDestinationOf(pub.form.id)) delete hidden[GROWTH_CONTEXT_PARAM];
  for (const [k, v] of Object.entries(recipient.prefill ?? {})) {
    if (def.hiddenFields.includes(k) && typeof v === "string") hidden[k] = v.slice(0, 500);
  }
  const utm = filterUtm(def, input.utm);
  const id = newId("rsp");
  const resumeToken = deriveRecipientResumeToken(id);
  await db.insert(responses).values({ id, formId: pub.form.id, versionId: pub.version.id, recipientId: recipient.id, resumeTokenHash: hashToken(resumeToken), hidden, utm, currentPage: def.pages[0].id, startedAt: now, testMode: pub.form.testMode, meta: { startedAt: now.toISOString() } });
  await advanceAndEmit(recipient.id, pub.form.id, "opened", now);
  return {
    resumeToken,
    responseId: id,
    versionNumber: pub.version.number,
    startedAt: now.toISOString(),
    testMode: pub.form.testMode,
    prefill: recipientPrefill(recipient, def),
    hidden,
    recipientStatus: statusAfterOpened(recipient.status),
    existing: false,
  };
}

/**
 * Read a draft for resuming (ruling 13). Submitted/edited/deleted rows
 * answer `{ status: "submitted" }` and NOTHING else — no rights token
 * here; unknown tokens answer null (uniform 404 upstream). A file the sweep
 * has deleted since (72 h without a change) is taken out of the answers, and
 * `filesRemoved` names its question, so the form can ask for it again
 * instead of listing a file submit would drop.
 */
export async function readDraft(resumeToken: string): Promise<
  | { status: "draft"; formKey: string; versionNumber: number; definition: FormDefinition; answers: Answers; filesRemoved: string[]; hidden: Record<string, string>; currentPageId: string | null; updatedAt: string; startedAt: string }
  | { status: "submitted" }
  | null
> {
  const d = await loadDraft(resumeToken);
  if (!d) return null;
  if (d.response.status !== "draft") return { status: "submitted" };
  const meta = d.response.meta as ResponseMeta & { draftAnswers?: Answers };
  let definition = d.version.definition;
  // A draft made with Growth's context leaves out the questions Growth already had answers to (`lib/growth/context.ts`).
  definition = withoutFields(definition, growthMetaOf(d.response.meta)?.fields ?? []);
  const { answers, filesRemoved } = await withoutMissingFiles(d.response, definition, meta.draftAnswers ?? {});
  return {
    status: "draft",
    formKey: d.form.key,
    versionNumber: d.version.number,
    definition,
    answers,
    filesRemoved,
    // The values the server evaluates logic with at submit: the browser must use the same. A destination's handle is never one a
    // form's logic reads (a reserved key), and a resume link travels: it goes without it.
    hidden: shownHidden(d.response.hidden),
    currentPageId: d.response.currentPage,
    updatedAt: d.response.updatedAt.toISOString(),
    startedAt: d.response.startedAt.toISOString(),
  };
}

/**
 * The draft's answers without the files that no longer exist, by submit's own rule (this response's unpurged files,
 * on that question), and the visible questions that lost one.
 */
async function withoutMissingFiles(
  response: { id: string; hidden: Record<string, string> },
  definition: FormDefinition,
  saved: Answers,
): Promise<{ answers: Answers; filesRemoved: string[] }> {
  const isSignature = (v: unknown): v is { fileId: string } => typeof v === "object" && v !== null && typeof (v as { fileId?: unknown }).fileId === "string";
  const holding = definition.fields.filter((f) => (f.type === "file_upload" && Array.isArray(saved[f.id])) || (f.type === "signature" && isSignature(saved[f.id])));
  if (holding.length === 0) return { answers: saved, filesRemoved: [] };
  const kept = await db.select({ id: files.id, fieldId: files.fieldId }).from(files).where(and(eq(files.responseId, response.id), isNull(files.purgedAt)));
  const exists = new Set(kept.map((f) => `${f.fieldId}:${f.id}`));
  const answers = { ...saved };
  const lost: string[] = [];
  for (const f of holding) {
    const value = saved[f.id];
    if (Array.isArray(value)) {
      const left = (value as string[]).filter((id) => exists.has(`${f.id}:${id}`));
      if (left.length === value.length) continue;
      answers[f.id] = left;
    } else {
      if (isSignature(value) && exists.has(`${f.id}:${value.fileId}`)) continue;
      delete answers[f.id];
    }
    lost.push(f.id);
  }
  if (lost.length === 0) return { answers, filesRemoved: [] };
  const { visible } = evaluate(definition, answers, { now: new Date().toISOString().slice(0, 10), currentPageId: definition.pages[definition.pages.length - 1].id, hidden: response.hidden });
  return { answers, filesRemoved: lost.filter((id) => visible.has(id)) };
}

const RESUME_EMAILS_MAX = 3;

/**
 * Email a draft's resume link to an address the respondent typed. The
 * email is the §8 FIXED template — form title + link, never draft
 * content. Caps in order: address validity, disposable-domain refusal,
 * 3 per draft lifetime (durable in meta.resumeEmails), then in-memory
 * per-address and per-IP day buckets (ruling 6).
 */
export async function sendResumeLink(
  resumeToken: string,
  email: string,
  ip: string,
  now = new Date(),
): Promise<
  | { ok: true }
  | { ok: false; code: "draft_not_found" | "already_submitted" | "email_invalid" | "email_disposable" | "resume_limit" | "email_limited" }
  | { ok: false; code: "mail_off"; resumeUrl: string }
> {
  const d = await loadDraft(resumeToken);
  if (!d) return { ok: false, code: "draft_not_found" };
  if (d.response.status !== "draft") return { ok: false, code: "already_submitted" };
  if (!isEmailAddress(email)) return { ok: false, code: "email_invalid" };
  if (isDisposableEmail(email)) return { ok: false, code: "email_disposable" };
  const sentSoFar = d.response.meta.resumeEmails ?? 0;
  if (sentSoFar >= RESUME_EMAILS_MAX) return { ok: false, code: "resume_limit" };
  if (!rateLimit("resume_addr", email.toLowerCase(), { max: 5, windowMs: 86_400_000 }) || !rateLimit("resume_ip", ip, { max: 20, windowMs: 86_400_000 })) {
    return { ok: false, code: "resume_limit" };
  }
  const [settingsRow] = await db.select({ days: instanceSettings.draftRetentionDays }).from(instanceSettings).limit(1);
  const resumeUrl = `${env().FORMS_ORIGIN}/e/${resumeToken}`;
  const rendered = renderResumeEmail({ formName: publicFormTitle(d), resumeUrl, orgName: orgName(), expiresInDays: settingsRow?.days, takesFiles: d.version.definition.fields.some((f) => f.type === "file_upload" || f.type === "signature") });
  const sent = await sendRespondentEmail({ to: email, emailType: "resume", ...rendered }, now);
  // No mail service: nothing went out, so the respondent gets the link itself. They already hold the
  // token it carries (this request named it), so handing it back reveals nothing new.
  if (!sent.ok) return sent.code === "mail_off" ? { ok: false, code: "mail_off", resumeUrl } : { ok: false, code: "email_limited" };
  // Atomic jsonb patch: bumping the counter must not clobber a concurrent
  // autosave's meta.draftAnswers, so only the one key is written (the
  // pre-read `sentSoFar` stays the cap check — the race window being
  // closed here is the write, not the read).
  await db.execute(dsql`UPDATE responses SET meta = jsonb_set(meta, '{resumeEmails}',
    to_jsonb(COALESCE((meta->>'resumeEmails')::int, 0) + 1)) WHERE id = ${d.response.id}`);
  return { ok: true };
}

export async function loadDraft(resumeToken: string) {
  const [row] = await db.select().from(responses).where(eq(responses.resumeTokenHash, hashToken(resumeToken))).limit(1);
  if (!row) return null;
  const [version] = await db.select().from(formVersions).where(eq(formVersions.id, row.versionId)).limit(1);
  const [form] = await db.select().from(forms).where(eq(forms.id, row.formId)).limit(1);
  return version && form ? { response: row, version, form } : null;
}

/** The draft's recipient (id + authMode) — null for anonymous drafts (and a deleted recipient's torn race). */
export async function draftRecipient(recipientId: string | null): Promise<Pick<Recipient, "id" | "authMode" | "expiresAt" | "status" | "deletedAt"> | null> {
  if (recipientId === null) return null;
  const [rcp] = await db.select({ id: recipients.id, authMode: recipients.authMode, expiresAt: recipients.expiresAt, status: recipients.status, deletedAt: recipients.deletedAt }).from(recipients).where(eq(recipients.id, recipientId)).limit(1);
  return rcp ?? null;
}

/**
 * §9's single answer: true when the draft belongs to an otp recipient and
 * `session` is absent or another recipient's (dead/invalid/revoked sessions
 * already resolved to null upstream). Link recipients and anonymous drafts
 * never mismatch.
 */
export function sessionMismatch(recipient: Pick<Recipient, "id" | "authMode"> | null, session: RespondentSession | null): boolean {
  return recipient?.authMode === "otp" && (session === null || session.recipientId !== recipient.id);
}

/**
 * The fill-surface gate (§9): routes call this after loading the draft,
 * before any work. Anonymous drafts and link recipients pass with a null
 * session; an otp recipient's draft demands a live session for the SAME
 * recipient — absent/invalid/expired/mismatched all answer the one code.
 */
export async function requireDraftSession(
  response: { recipientId: string | null; status?: string },
  req: Request,
  now = new Date(),
): Promise<{ ok: true; session: RespondentSession | null } | { ok: false; code: "respondent_session_expired" | "recipient_expired" | "recipient_withdrawn" }> {
  const recipient = await draftRecipient(response.recipientId);
  // A deleted recipient's unfinished draft is closed off: nothing more is read, saved or submitted on it. A
  // response already submitted stays the rights page's and is never refused here.
  if (recipient?.deletedAt && response.status === "draft") return { ok: false, code: "recipient_withdrawn" };
  // An invitation's expiry holds for the draft it opened too, not only for opening it: past it, nothing more is
  // saved or submitted on that link. A submitted response is the rights page's, never refused here.
  if (recipient && response.status === "draft" && (recipient.status === "expired" || (recipient.expiresAt !== null && recipient.expiresAt <= now))) {
    return { ok: false, code: "recipient_expired" };
  }
  if (recipient?.authMode !== "otp") return { ok: true, session: null };
  const session = await sessionForRequest(req, now);
  if (session === null || session.recipientId !== recipient.id) return { ok: false, code: "respondent_session_expired" };
  return { ok: true, session };
}

type SaveDraftResult = { error: "draft_not_found" | "already_submitted" | "unknown_page" | "invalid_body" } | { updatedAt: string };

/** True for a plain JSON object (not null, not an array) — what `answers` must be. */
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export async function saveDraft(resumeToken: string, body: { answers: Record<string, unknown>; currentPageId: string; updatedAt: string }): Promise<SaveDraftResult> {
  if (!isPlainObject(body.answers) || typeof body.currentPageId !== "string" || typeof body.updatedAt !== "string") return { error: "invalid_body" as const };
  const d = await loadDraft(resumeToken);
  if (!d) return { error: "draft_not_found" as const };
  if (d.response.status !== "draft") return { error: "already_submitted" as const };
  if (!d.version.definition.pages.some((p) => p.id === body.currentPageId)) return { error: "unknown_page" as const };
  const updatedAt = new Date();
  // Draft answers live on the response row until submit (no answers rows yet). Patch only
  // meta.draftAnswers so a concurrent resumeEmails update cannot be overwritten by the
  // meta snapshot loaded above; COALESCE also creates the object/key from an absent meta.
  const updated = await db.update(responses).set({
    currentPage: body.currentPageId,
    updatedAt,
    meta: dsql<ResponseMeta>`jsonb_set(COALESCE(${responses.meta}, '{}'::jsonb), '{draftAnswers}', ${JSON.stringify(body.answers)}::jsonb, true)`,
  }).where(and(eq(responses.id, d.response.id), eq(responses.status, "draft"))).returning({ id: responses.id });
  if (updated.length === 0) return { error: "already_submitted" as const };
  // §6: the first save carrying an answer flips the recipient to started —
  // forward-only advancement makes every later qualifying save a free no-op.
  if (d.response.recipientId !== null && Object.keys(body.answers).length > 0) {
    await advanceAndEmit(d.response.recipientId, d.response.formId, "started", updatedAt);
  }
  return { updatedAt: updatedAt.toISOString() };
}
