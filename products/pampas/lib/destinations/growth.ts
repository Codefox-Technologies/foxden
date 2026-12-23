import { pairedPeer } from "@codefox/shared/env";
import {
  PAMPAS_GROWTH_MAX_FIELDS,
  type PampasGrowthFormsAnswer,
} from "@codefox/shared/contracts/pampas-growth.ts";
import type { Peer, PeerResult } from "@codefox/shared/contracts/peer.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { signUpForms, signUpTake } from "@codefox/shared/suite/growth-messages.ts";
import { env } from "@/lib/config/env";
import { growthMetaOf } from "@/lib/growth/context";
import type { DestinationConfig } from "@/lib/db/schema";
import { isBareAddrSpec } from "./auto-reply";
import type { DeliveryContext } from "./deliver";
import { scrubResponseBody } from "./envelope";
import { OUTBOUND_TIMEOUT_MS } from "./outbound";
import { type AttemptDetail, DeliveryHttpError, type WebhookOutcome } from "./webhook";

/**
 * The growth destination: each response (not test mode, not spam) becomes a sign-up on a Growth form of kind pampas,
 * through Growth's signed door (`@codefox/shared/contracts/pampas-growth.ts`). The body carries the respondent's
 * address (the OTP-proven one first), whether they ticked the agreement (a yes/no field), that field's label from the
 * response's own form version (the words they agreed to), and the mapped first name, last name and company. Four more
 * keys ride only when there is something to say, so an older Growth and a newer Pampas still agree: `context` (the
 * showing's id, from the token this server verified when the draft was made), `attributes` (`attr:<key>` fields),
 * `topic_ids` (the options ticked, by the destination's own map) and `utm` (the address's campaign tags).
 *
 * Growth refuses for good what no retry can change (404 an unknown form, 410 an archived one, 422 not agreed): those
 * end the delivery as dead with Growth's reason, never retried. Anything else rides the outbox's backoff. A response
 * with no usable address is ended the same way. Off while the pair secret is unset: the dialog does not offer it.
 */

/** Terminal: Growth refused this response, or there is no address to sign up. No retry can change it. */
export class GrowthRefused extends Error {
  constructor(
    readonly reason: string,
    readonly detail?: AttemptDetail,
  ) {
    super(reason);
  }
}

/** Growth's origin and the pair secret, or null while the link is off. */
export function growthPeer(): Peer | null {
  const peer = pairedPeer("growth", "GROWTH_PAMPAS_SECRET", env() as unknown as Record<string, string | undefined>);
  return peer ? { origin: peer.origin.replace(/\/+$/, ""), secret: peer.secret } : null;
}

type GrowthConfig = Extract<DestinationConfig, { type: "growth" }>;

/** The contract's own shapes (`pampas-growth.ts`), so a value that would be refused for good is cut or left out here, never sent to fail. */
const ATTRIBUTE_KEY = /^attr:[a-z][a-z0-9_]{0,59}$/;
const TOPIC_ID = /^[A-Za-z0-9_.:-]{1,120}$/;
const UTM_SENT = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;

/**
 * One sign-up as Growth is sent it. The agreement is true only for a yes/no answer of true; its words are the field's label as the response's version showed it.
 */
export function renderGrowthSignup(ctx: Pick<DeliveryContext, "form" | "definition" | "version" | "response" | "answers">, config: GrowthConfig) {
  const byId = new Map(ctx.answers.map((a) => [a.fieldId, a]));
  const text = (fieldId: string | undefined): string | undefined => {
    if (!fieldId) return undefined;
    const a = byId.get(fieldId);
    const t = a?.text ?? (typeof a?.value === "string" ? a.value : undefined);
    return t && t.trim() ? t.trim().slice(0, 200) : undefined;
  };
  const email = ctx.response.verifiedEmail ?? byId.get(config.emailFieldId)?.text ?? (typeof byId.get(config.emailFieldId)?.value === "string" ? (byId.get(config.emailFieldId)!.value as string) : undefined);
  if (!email || !isBareAddrSpec(email.trim())) throw new GrowthRefused("growth_no_email");
  const consent = ctx.definition.fields.find((f) => f.id === config.consentFieldId);
  const answers: Record<string, string> = {};
  for (const name of ["first_name", "last_name", "company"] as const) {
    const v = text(config.mapping?.[name]);
    if (v) answers[name] = v;
  }
  const extra = signupExtras(ctx, config, text, byId);
  return {
    v: 1,
    growth_form_key: config.growthFormKey,
    response_id: ctx.response.id,
    // Whole seconds read as the contract's examples do; a time with milliseconds keeps them.
    submitted_at: (ctx.response.submittedAt ?? ctx.response.startedAt).toISOString().replace(/\.000Z$/, "Z"),
    email: email.trim().toLowerCase(),
    agreed: byId.get(config.consentFieldId)?.value === true,
    wording: (consent?.label ?? "").trim().slice(0, 2000),
    answers,
    pampas_form: { key: ctx.form.key, title: ctx.form.name.slice(0, 200), version: ctx.version.number },
    ...extra,
  };
}

/** `context`, `attributes`, `topic_ids` and `utm`, each only when it has something to say, in the contract's order. */
function signupExtras(
  ctx: Pick<DeliveryContext, "response">,
  config: GrowthConfig,
  text: (fieldId: string | undefined) => string | undefined,
  byId: Map<string, DeliveryContext["answers"][number]>,
): { context?: string; attributes?: Record<string, string>; topic_ids?: string[]; utm?: Record<string, string> } {
  const out: { context?: string; attributes?: Record<string, string>; topic_ids?: string[]; utm?: Record<string, string> } = {};
  const context = growthMetaOf(ctx.response.meta)?.id;
  if (context) out.context = context;
  const attributes: Record<string, string> = {};
  for (const [name, fieldId] of Object.entries(config.mapping ?? {})) {
    if (!ATTRIBUTE_KEY.test(name) || Object.keys(attributes).length >= PAMPAS_GROWTH_MAX_FIELDS) continue;
    const v = text(fieldId);
    if (v) attributes[name] = v;
  }
  if (Object.keys(attributes).length > 0) out.attributes = attributes;
  if (config.topics) {
    const ticked = byId.get(config.topics.fieldId)?.value;
    const ids = Array.isArray(ticked)
      ? ticked.flatMap((option) => (typeof option === "string" && Object.hasOwn(config.topics!.map, option) && TOPIC_ID.test(config.topics!.map[option]!) ? [config.topics!.map[option]!] : []))
      : [];
    const unique = [...new Set(ids)].slice(0, 50);
    if (unique.length > 0) out.topic_ids = unique;
  }
  const utm: Record<string, string> = {};
  for (const key of UTM_SENT) {
    const v = ctx.response.utm?.[key];
    if (typeof v === "string" && v.trim()) utm[key] = v.trim().slice(0, 200);
  }
  if (Object.keys(utm).length > 0) out.utm = utm;
  return out;
}

/** What came of one response Growth was sent: a 404, 410 or 422 ends it for good with Growth's reason; anything else retries. */
export function growthOutcome(said: PeerResult<unknown>, answers: DeliveryContext["answers"]): WebhookOutcome {
  // An answer that does not read is still Growth's 2xx: it has the response.
  if (said.ok || said.why === "unreadable") return { outcome: "delivered", detail: { statusCode: 200 } };
  if (said.why !== "status") throw new Error(`growth did not answer (${said.why})`);
  const detail: AttemptDetail = { statusCode: said.status, responseBody: scrubResponseBody(JSON.stringify(said.body) ?? "", answers) };
  if (said.status === 404 || said.status === 410 || said.status === 422) throw new GrowthRefused(growthReason(said.status, said.body), detail);
  throw new DeliveryHttpError(detail, `growth returned ${said.status}`);
}

/** Growth's refusal as a delivery's reason: `growth_<error>`, or its status. */
export function growthReason(status: number, body: unknown): string {
  const error = (body as { error?: unknown } | null | undefined)?.error;
  return typeof error === "string" && /^[a-z_]{1,40}$/.test(error) ? `growth_${error}` : `growth_${status}`;
}

export async function deliverGrowth(ctx: DeliveryContext, config: GrowthConfig): Promise<WebhookOutcome> {
  const peer = growthPeer();
  // Retryable: the link may be set mid-backoff.
  if (!peer) throw new Error("growth link missing");
  const said = await askPeer(signUpTake, renderGrowthSignup(ctx, config), { from: "pampas", to: "growth", peer, timeoutMs: OUTBOUND_TIMEOUT_MS });
  return growthOutcome(said, ctx.answers);
}

/** The Growth forms a destination may name (kind pampas, live), for the dialog; [] while the link is off or Growth does not answer. */
export async function listGrowthForms(): Promise<PampasGrowthFormsAnswer["forms"]> {
  const peer = growthPeer();
  if (!peer) return [];
  const said = await askPeer(signUpForms, {}, { from: "pampas", to: "growth", peer, timeoutMs: OUTBOUND_TIMEOUT_MS });
  return said.ok ? said.data.forms : [];
}
