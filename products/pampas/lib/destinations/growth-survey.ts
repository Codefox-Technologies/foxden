import {
  PAMPAS_SURVEY_QUESTION_TYPES,
  type PampasGrowthSurveysAnswer,
  type PampasSurveyQuestion,
  type PampasSurveyQuestionType,
} from "@codefox/shared/contracts/pampas-growth.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { surveyAnswer, surveyPair, surveysRead } from "@codefox/shared/suite/growth-messages.ts";
import type { Field, FormDefinition } from "@codefoxai/pampas-core";
import { env } from "@/lib/config/env";
import type { DestinationConfig } from "@/lib/db/schema";
import { answerText } from "@/lib/responses/answer-text";
import { isBareAddrSpec } from "./auto-reply";
import type { DeliveryContext } from "./deliver";
import { growthOutcome, growthPeer, growthReason } from "./growth";
import { OUTBOUND_TIMEOUT_MS } from "./outbound";
import type { WebhookOutcome } from "./webhook";

/**
 * The growth_survey destination (Growth's round B, surveys and site capture): this form is a longer survey in Growth.
 * Saving the destination pairs it with the Growth survey it names (the pair door, with the published version's
 * questions), each later publish pairs it again, and each response (not test mode, not spam) is delivered as one
 * answer through Growth's signed survey door (`@codefox/shared/contracts/pampas-growth.ts`).
 *
 * What a response carries: the address Pampas proved by a one-time code apart from one only typed (Growth joins an
 * answer to a person only by a proof), the two reserved hidden keys Growth's links add (`gk`, `gw`), and each answer as
 * words, a number, yes or no, or option ids. **Never a file upload or a signature**: they stay in Pampas. Growth's 404,
 * 410 and 422 end a delivery for good; anything else rides the outbox's backoff. Off while the pair secret is unset.
 */

type GrowthSurveyConfig = Extract<DestinationConfig, { type: "growth_survey" }>;

const SENT_TYPES = new Set<string>(PAMPAS_SURVEY_QUESTION_TYPES);
/**
 * A field Growth may read: never a file, a signature, a statement or a section; and never an email field, whose answer
 * goes only as `email_typed` (Growth keeps no typed address, so it must not ride in among the answers).
 */
export const sendsToGrowth = (f: Pick<Field, "type">): boolean => SENT_TYPES.has(f.type) && f.type !== "email";

/** The published version's questions, as the pair door names them. */
export function surveyQuestions(definition: FormDefinition): PampasSurveyQuestion[] {
  return definition.fields
    .filter(sendsToGrowth)
    .slice(0, 100)
    .map((f) => ({
      key: f.key,
      type: f.type as PampasSurveyQuestionType,
      label: f.label.slice(0, 300),
      ...(f.options?.length ? { options: f.options.slice(0, 50).map((o) => ({ id: o.id.slice(0, 64), label: o.label.slice(0, 300) })) } : {}),
      ...(f.scale && (f.type === "rating" || f.type === "opinion_scale") ? { scale: { min: f.scale.min, max: f.scale.max } } : {}),
    }));
}

/** One answer's value as the response door carries it: a matrix or an address as text, words cut at 2,000. */
function valueOf(f: Field, v: unknown): string | number | boolean | string[] | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) return v;
  if (Array.isArray(v) && v.every((x) => typeof x === "string")) return (v as string[]).slice(0, 50).map((x) => x.slice(0, 64));
  if (typeof v === "string" && f.options?.some((o) => o.id === v)) return [v];
  const text = typeof v === "string" ? v : answerText(f, v);
  return text === null ? null : text.slice(0, 2000);
}

/**
 * One response as Growth is sent it. The proven address is the response's verified one; a typed address is the first email field's answer when it is not that one.
 */
export function renderGrowthSurveyResponse(ctx: Pick<DeliveryContext, "form" | "definition" | "version" | "response" | "answers">, config: GrowthSurveyConfig) {
  const fields = new Map(ctx.definition.fields.map((f) => [f.id, f]));
  const proven = ctx.response.verifiedEmail?.trim().toLowerCase() || null;
  const typedRaw = ctx.answers.find((a) => fields.get(a.fieldId)?.type === "email");
  const typedText = typeof typedRaw?.value === "string" ? typedRaw.value.trim().toLowerCase() : null;
  const typed = typedText && isBareAddrSpec(typedText) && typedText !== proven ? typedText : null;
  const hidden: { gk?: string; gw?: string } = {};
  if (typeof ctx.response.hidden?.gk === "string" && /^[A-Za-z0-9]{22}$/.test(ctx.response.hidden.gk)) hidden.gk = ctx.response.hidden.gk;
  if (typeof ctx.response.hidden?.gw === "string" && /^[a-z0-9]{6,20}$/.test(ctx.response.hidden.gw)) hidden.gw = ctx.response.hidden.gw;
  const answers = ctx.answers
    .map((a) => ({ a, f: fields.get(a.fieldId) }))
    .filter((x): x is { a: (typeof ctx.answers)[number]; f: Field } => Boolean(x.f && sendsToGrowth(x.f)))
    .slice(0, 100)
    .map(({ a, f }) => ({ key: f.key, value: valueOf(f, a.value) }));
  return {
    v: 1,
    growth_survey_key: config.growthSurveyKey,
    response_id: ctx.response.id,
    submitted_at: (ctx.response.submittedAt ?? ctx.response.startedAt).toISOString().replace(/\.000Z$/, "Z"),
    pampas_form: { key: ctx.form.key, title: ctx.form.name.slice(0, 200), version: ctx.version.number },
    email_proven: proven && isBareAddrSpec(proven) ? proven : null,
    email_typed: typed,
    hidden,
    answers,
  };
}

/** Deliver one response. */
export async function deliverGrowthSurvey(ctx: DeliveryContext, config: GrowthSurveyConfig): Promise<WebhookOutcome> {
  const peer = growthPeer();
  // Retryable: the link may be set mid-backoff.
  if (!peer) throw new Error("growth link missing");
  const said = await askPeer(surveyAnswer, renderGrowthSurveyResponse(ctx, config), { from: "pampas", to: "growth", peer, timeoutMs: OUTBOUND_TIMEOUT_MS });
  return growthOutcome(said, ctx.answers);
}

export type PairOutcome = { ok: true } | { ok: false; error: "growth_not_linked" | "growth_paired_elsewhere" | "growth_unknown_survey" | "growth_archived_survey" | "growth_unavailable" };

/**
 * Pair this form with the Growth survey, sending the published version's questions: when the destination is saved, and
 * again on each new published version. Growth answers 422 `paired_elsewhere` while another Pampas form holds it.
 */
export async function pairGrowthSurvey(form: { key: string; name: string }, version: { number: number; definition: FormDefinition }, config: GrowthSurveyConfig): Promise<PairOutcome> {
  const peer = growthPeer();
  if (!peer) return { ok: false, error: "growth_not_linked" };
  const said = await askPeer(surveyPair, {
    v: 1,
    growth_survey_key: config.growthSurveyKey,
    pampas_form: { key: form.key, title: form.name.slice(0, 200), version: version.number, address: `${env().FORMS_ORIGIN.replace(/\/+$/, "")}/f/${form.key}` },
    questions: surveyQuestions(version.definition),
  }, { from: "pampas", to: "growth", peer, timeoutMs: OUTBOUND_TIMEOUT_MS });
  if (said.ok || said.why === "unreadable") return { ok: true };
  const reason = said.why === "status" ? growthReason(said.status, said.body) : null;
  if (reason === "growth_paired_elsewhere" || reason === "growth_unknown_survey" || reason === "growth_archived_survey") return { ok: false, error: reason };
  return { ok: false, error: "growth_unavailable" };
}

/**
 * After a publish: pair each of the form's growth_survey destinations again with the new version's questions. Best
 * effort, as the version is committed already: a refusal is the destination's to show, never the publish's.
 */
export async function pairGrowthSurveysOf(form: { id: string; key: string; name: string }, version: { number: number; definition: FormDefinition }): Promise<void> {
  if (!growthPeer()) return;
  const { db } = await import("@/lib/db/client");
  const { destinations } = await import("@/lib/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const rows = await db.select().from(destinations).where(and(eq(destinations.formId, form.id), eq(destinations.type, "growth_survey"), eq(destinations.enabled, true)));
  for (const d of rows) {
    if (d.config.type !== "growth_survey") continue;
    const paired = await pairGrowthSurvey(form, version, d.config);
    if (!paired.ok) await db.update(destinations).set({ disabledReason: paired.error, updatedAt: new Date() }).where(eq(destinations.id, d.id));
    else if (d.disabledReason?.startsWith("growth_")) await db.update(destinations).set({ disabledReason: null, updatedAt: new Date() }).where(eq(destinations.id, d.id));
  }
}

/** The Growth surveys a destination may name (kind pampas, live), for the dialog; [] while the link is off or Growth does not answer. */
export async function listGrowthSurveys(): Promise<PampasGrowthSurveysAnswer["surveys"]> {
  const peer = growthPeer();
  if (!peer) return [];
  const said = await askPeer(surveysRead, {}, { from: "pampas", to: "growth", peer, timeoutMs: OUTBOUND_TIMEOUT_MS });
  return said.ok ? said.data.surveys : [];
}
