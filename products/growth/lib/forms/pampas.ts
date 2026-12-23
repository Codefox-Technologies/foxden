import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { pampasGrowthSignupSchema, type PampasGrowthFormsAnswer, type PampasGrowthRefusal, type PampasGrowthSignupAnswer } from "@codefox/shared/contracts/pampas-growth.ts";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import { env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { formSignups, forms } from "@/lib/db/schema";
import type { Via } from "@/lib/outward/hold";
import { countSite } from "@/lib/sites/counts";
import { createForm, topicNamesOf, type FormInput, type FormRow } from "./forms";
import { FORM_GUARDS } from "./guards";
import { pampasOrigin as linkOrigin, practicePampasDir } from "./pampas-link";
import { liveTopicsOf, submitSignup, type RecordInput } from "./signup";
import { readShowing, showingValues, type ShowingRow } from "./showing";
import { startStamp } from "./tokens";

/**
 * Always a confirmation email first, whatever a public Pampas form lets anyone type, and nothing a contact already
 * had changes until they confirm. One Growth form takes one Pampas form's responses: the first to deliver becomes its
 * pair, and a delivery from any other is refused.
 */

export const PAMPAS_COPY = {
  notLinked: `Pampas is not linked to ${HEAD.name} on this server.`,
  finish: (name: string) => `Finish in Pampas: open the form's Destinations, add ${HEAD.name} and choose ${name}.`,
} as const;

/** The pair secret, or null while the link is off. Growth's Pampas doors read it alone: they answer 503 for a practice Pampas. */
export const pampasSecret = (): string | null => env().GROWTH_PAMPAS_SECRET ?? null;
/** Pampas' address, for a link to it, or null (the practice one's while it is on: `./pampas-link.ts`). */
export const pampasOrigin = (): string | null => linkOrigin();
export const pampasLinked = (): boolean => pampasSecret() !== null || practicePampasDir() !== null;

/** It takes nothing until a person adds it as a destination in Pampas, so there is nothing to hold here. */
export async function connectPampasForm(db: Db, by: User, input: Pick<FormInput, "name" | "topicIds" | "confirm" | "afterMessage" | "tags">, via: Via): Promise<Refused | FormRow> {
  if (!pampasLinked()) return { error: PAMPAS_COPY.notLinked };
  return createForm(db, by, { ...input, kind: "pampas" }, { via });
}

export async function pampasForms(db: Db): Promise<PampasGrowthFormsAnswer> {
  const rows = await db.select().from(forms).where(and(eq(forms.kind, "pampas"), isNull(forms.archivedAt))).orderBy(asc(forms.name)).limit(200);
  const names = await topicNamesOf(db, rows.flatMap((r) => r.topicIds));
  return { forms: rows.map((r) => ({ key: r.publicKey, name: r.name, topics: r.topicIds.map((t) => names.get(t)).filter((n): n is string => Boolean(n)), confirm: r.confirm, paired_with: r.pampasForm?.key ?? null })) };
}

export type PampasAnswer = { status: 200; body: PampasGrowthSignupAnswer } | { status: 400 | 401 | 404 | 410 | 422 | 503; body: PampasGrowthRefusal };

const refusal = (status: 400 | 401 | 404 | 410 | 422 | 503, error: PampasGrowthRefusal["error"], message: string): PampasAnswer => ({ status, body: { error, message } });

export async function receivePampasSignup(db: Db, rawBody: string, now: Date = new Date()): Promise<PampasAnswer> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return refusal(400, "bad_request", "The delivery is not JSON.");
  }
  const read = pampasGrowthSignupSchema.safeParse(parsed);
  if (!read.success) return refusal(400, "bad_request", "The delivery does not have the shape the contract names.");
  const d = read.data;
  const [form] = await db.select().from(forms).where(eq(forms.publicKey, d.growth_form_key)).limit(1);
  if (!form) return refusal(404, "unknown_form", `${HEAD.name} has no Pampas form with that key.`);
  // A form of Growth's own is shown through the Pampas form made for it (`./pampas-make.ts`): it takes that one form's
  // responses and never pairs with the first to deliver. A connected Pampas form (kind pampas) pairs by its first one.
  const hosted = form.kind === "growth";
  if (hosted && !form.pampasForm) return refusal(404, "unknown_form", `${HEAD.name} has no Pampas form with that key.`);
  if (hosted && form.pampasForm!.key !== d.pampas_form.key) return refusal(422, "paired_elsewhere", `That ${HEAD.name} form takes another Pampas form's responses.`);
  if (form.archivedAt) return refusal(410, "archived_form", `That ${HEAD.name} form is archived: it takes no sign-ups.`);
  // Switched off (a tool's form no person turned on): nothing is recorded, and Pampas keeps the response to try again.
  if (hosted && form.switchedOffAt) return refusal(503, "not_now", `That ${HEAD.name} form is switched off, so it takes this response later.`);
  if (!d.agreed) return refusal(422, "not_agreed", "The person did not tick the agreement, so nothing was recorded.");
  const wording = d.wording.trim();
  if (!wording) return refusal(422, "no_wording", "The agreement field has no words, so there is nothing the person agreed to.");
  const repeat = async () => {
    const [seen] = await db
      .select({ id: formSignups.id })
      .from(formSignups)
      .where(and(eq(formSignups.formId, form.id), sql`${formSignups.evidence}->>'external_ref' = ${d.response_id}`))
      .limit(1);
    return Boolean(seen);
  };
  if (await repeat()) return { status: 200, body: { state: "done", confirm: true, repeat: true } };
  // The pair: the first Pampas form to deliver here is the one, held in one statement so two first deliveries from two
  // forms cannot both win; any other is refused, nothing recorded.
  const [paired] = hosted
    ? [form]
    : await db
        .update(forms)
        .set({ pampasForm: d.pampas_form })
        .where(and(eq(forms.id, form.id), sql`(${forms.pampasForm} IS NULL OR ${forms.pampasForm}->>'key' = ${d.pampas_form.key})`))
        .returning({ id: forms.id });
  if (!paired) return refusal(422, "paired_elsewhere", `That ${HEAD.name} form takes another Pampas form's responses: connect a Pampas form of its own in ${HEAD.name} for this one.`);
  // The one sign-up path, as a page's post reaches it: every topic the form names, agreed in Pampas. The person filled
  // the form in Pampas, by its own checks, when it says: that is the stamp a page's form would carry, so a delivery is
  // not taken for a machine's instant post; there is no honeypot to fill, and the guards run as for any other door.
  const values = new FormData();
  values.set("email", d.email);
  values.set("consent", "yes");
  if (!hosted) for (const t of form.topicIds) values.append("topic", t);
  for (const [k, v] of Object.entries(d.answers)) if (v && v.trim()) values.set(k, v.trim());
  values.set("started", startStamp(form.id, Math.min(Date.parse(d.submitted_at), now.getTime() - FORM_GUARDS.minFillMs)));
  values.set(PAMPAS_FORM_FIELD, JSON.stringify({ pampas_form: d.pampas_form, response_id: d.response_id }));
  let input: RecordInput = { values, ip: null, userAgent: null, page: "pampas", wording, externalRef: d.response_id };
  let showing: ShowingRow | null = null;
  if (hosted) {
    // A form of Growth's own: what the person chose (topics, attribute answers) is checked against the form here, never
    // trusted from Pampas, and the place it was shown at is the showing's, found by the token's id and this form alone.
    const offered = (await liveTopicsOf(db, form)).map((t) => t.id);
    if (form.topicMode === "choose") {
      // A topic the person did not pick is never joined: none valid is a response Growth cannot place, refused.
      const picked = [...new Set(d.topic_ids ?? [])].filter((t) => offered.includes(t));
      if (picked.length === 0) return refusal(422, "bad_request", "The response names no topic this form offers, so nothing was recorded.");
      for (const t of picked) values.append("topic", t);
    }
    for (const f of form.fields) {
      if (f.field !== "attribute" || !f.key) continue;
      const given = Object.entries(d.attributes ?? {}).find(([k]) => k.slice("attr:".length).toLowerCase() === f.key!.toLowerCase())?.[1];
      if (given?.trim()) values.set(`attr:${f.key}`, given.trim());
    }
    const at = Date.parse(d.submitted_at);
    showing = d.context && Number.isFinite(at) ? await readShowing(db, d.context, form.id, new Date(at)) : null;
    if (showing) {
      showingValues(showing, values);
      input = { ...input, page: showing.place, gpc: showing.gpc, host: showing.host ?? undefined, knownContactId: showing.contactId, viaPampas: true };
    } else {
      // No showing, or one that had expired when the person submitted: recorded as a Pampas sign-up with no context.
      input = { ...input, viaPampas: true };
    }
    // The page address's campaign tags are a claim: kept only by a form that keeps that address field, as any page's are.
    for (const [k, v] of Object.entries(d.utm ?? {})) if (v?.trim() && !values.has(`param:${k}`)) values.set(`param:${k}`, v.trim());
  }
  try {
    const answer = await submitSignup(db, { ...form, confirm: true }, input, now);
    if (answer.kind === "archived") return refusal(410, "archived_form", `That ${HEAD.name} form is archived: it takes no sign-ups.`);
    if (answer.kind === "closed") {
      // No live topic is for good; no mail service to confirm with is for now.
      const topicsGone = (await liveTopicsOf(db, form)).length === 0;
      return topicsGone
        ? refusal(410, "archived_form", `That ${HEAD.name} form takes no sign-ups now: its topics are archived.`)
        : refusal(503, "not_now", `${HEAD.name} cannot send the confirmation email now, so it takes this response later.`);
    }
    if (answer.kind === "captcha") return refusal(503, "not_now", `That ${HEAD.name} form is asking for a captcha while a burst of sign-ups passes: it takes this response later.`);
    if (answer.kind === "invalid") return refusal(422, "bad_request", Object.values(answer.errors).join(" "));
    // A website's script showed it: its count, once per response. Only a sign-up that was recorded (and so carries the
    // response's id, which the repeat check above finds) is counted, so a retry of this delivery never counts twice.
    if (showing?.siteId && answer.kind === "done" && answer.signupId) await countSite(db, showing.siteId, "signup", form.publicKey, now);
  } catch (err) {
    // Two deliveries of one response at once: the second meets the index, and is the repeat it is.
    if (isUniqueViolation(err)) return { status: 200, body: { state: "done", confirm: true, repeat: true } };
    throw err;
  }
  await db.update(forms).set({ pampasForm: sql`coalesce(${forms.pampasForm}, '{}'::jsonb) || ${JSON.stringify(d.pampas_form)}::jsonb`, pampasLastAt: now }).where(eq(forms.id, form.id));
  return { status: 200, body: { state: "done", confirm: true, repeat: false } };
}

/** The value a delivery hands its sign-up's hook (`lib/pages/signup-hooks.ts`): the Pampas form and response, for the evidence. */
export const PAMPAS_FORM_FIELD = "__pampas";
