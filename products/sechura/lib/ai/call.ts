import { sql } from "drizzle-orm";
import { createLlmClient } from "@codefox/shared/ai/client.ts";
import type { CompletionRequest, DetailedCompletion } from "@codefox/shared/ai/core.ts";
import { withCommandTx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import {
  AiTransportFault, DATA_RULE, wrapAsk, wrapData,
  type AiCallOutcome, type AiDestination, type AiRefusal, type AiRefusalCode, type CallModelInput, type CallModelResult, type PreSendRefusal,
} from "./contract";
import { checkRefs, countRefusal, ID_RE } from "./ledger";
import { currentTransport } from "./mode";
import { outputJsonSchema, providerSchemaProblems } from "./provider-schema";
import { spendTicket } from "./quota";
import { admissionRefusal, loadAiSettings } from "./settings";

/**
 * The ONE way Sechura reaches a model.
 * - Admission runs in one short transaction. Refused here, or by a spent quota ticket, nothing is sent and
 * no ai_call row is written; the day's refusal counter goes up.
 * - The provider is sent a subset of the output schema; the full zod schema is checked on the answer, or
 * the call is `invalid_output`. The answer is data: callModel never acts on it.
 * - The user message is the principal's own words (`ask`) and the data through wrapData. Record content
 * has no other way in.
 * - The ai_call row never holds prompt or output text.
 * Holds no transaction across the model call: never call it inside one.
 */

const OUTPUT_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * What a provider reports reaches the ledger only in a fixed vocabulary or a model id's shape, never free
 * text: a destination that echoes the prompt must not write its data where admins who can't read that data
 * look.
 * The vendors: this seam's backends, and Admin's (apps/auth/src/modules/llm/providers.ts there).
 */
const VENDORS = ["admin", "anthropic", "deepseek", "google", "groq", "moonshot", "openai", "openrouter", "typesafe", "xai"] as const;
/** What the shared backends append to a vendor's name when no HTTP status says it (`anthropic_refusal`). */
const SUFFIXES = ["refusal", "empty_response", "output_truncated", "schema_parse_failed", "classify_malformed", "empty_model", "unmappable_model", "no_model_for_tier"];
/** `<vendor>_<status>` or `<vendor>_<suffix>`: the head of an error, and Admin's relay of its vendor's error. */
const HEAD_RE = new RegExp(`^(?:${VENDORS.join("|")})_(?:\\d{3}|${SUFFIXES.join("|")})$`);
/** Admin decided against these requests, so retrying the same call will not help. */
const REFUSAL_CODES = [
  "app_disabled", "daily_call_limit_exceeded", "monthly_spend_limit_exceeded", "provider_not_configured", "gateway_not_configured",
  "person_daily_call_limit_exceeded", "person_monthly_spend_limit_exceeded", "total_monthly_spend_limit_exceeded",
  "model_has_no_provider", "model_not_allowed", "no_feed_secret", "unknown_app", "bad_signature", "contract_version_mismatch",
];
const GATEWAY_REFUSALS = new RegExp("\\b(?:" + REFUSAL_CODES.join("|") + ")\\b");
/** The codes kept after a head: Admin's refusals (gateway-auth.ts, limits.ts, the complete route) and the vendors' error types. */
const KNOWN_CODES: ReadonlySet<string> = new Set([
  ...REFUSAL_CODES, "provider_kind_mismatch", "bad_body", "bad_timestamp", "stale_request", "payload_too_large", "provider_header_forbidden",
  "duplicate_request", "upstream_error",
  "invalid_request_error", "authentication_error", "permission_error", "not_found_error", "request_too_large", "rate_limit_error",
  "api_error", "overloaded_error", "billing_error", "timeout_error",
  "rate_limit_exceeded", "insufficient_quota", "server_error", "context_length_exceeded", "model_not_found", "invalid_api_key",
]);

/** An error's code for the ledger: its head, then each following `:` part while it is in the vocabulary; else null. */
export function ledgerErrorCode(message: string): string | null {
  const [head = "", ...rest] = message.split(":");
  if (head !== "no_ai_provider_configured" && !HEAD_RE.test(head)) return null;
  const kept = [head];
  for (const p of rest) { if (!KNOWN_CODES.has(p) && !HEAD_RE.test(p)) break; kept.push(p); }
  return kept.join(":").slice(0, 100);
}

/** A model's name as reported, if it has a model id's shape (`name-1.2`, `vendor/name`), at most 100 characters; else null. */
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:-]*){0,2}$/;
export const modelIdOf = (reported: string | null | undefined): string | null =>
  reported && reported.length <= 100 && MODEL_ID_RE.test(reported) ? reported : null;
/** A provider as reported: one of the vendors. */
const PROVIDERS: ReadonlySet<string> = new Set(VENDORS);
const providerOf = (reported: string): string | null => (PROVIDERS.has(reported) ? reported : null);

function refusalOf(e: unknown): { code: Exclude<AiRefusalCode, "ai_off" | "ai_disabled" | "ai_destination_changed" | "feature_disabled" | "rate_limited">; errorCode: string | null } {
  const name = (e as { name?: unknown } | null)?.name;
  if (name === "TimeoutError" || name === "AbortError") return { code: "provider_error", errorCode: "timeout" };
  const msg = e instanceof Error ? e.message : String(e);
  const errorCode = ledgerErrorCode(msg);
  if (/_refusal\b/.test(msg)) return { code: "model_refused", errorCode };
  if (/_output_truncated\b/.test(msg)) return { code: "output_truncated", errorCode };
  if (/_(schema_parse_failed|empty_response)\b/.test(msg)) return { code: "invalid_output", errorCode };
  if (GATEWAY_REFUSALS.test(msg)) return { code: "provider_refused", errorCode };
  const status = /^[a-z]+_(\d{3})\b/.exec(msg)?.[1];
  if (status && ["400", "401", "403", "404", "413", "422"].includes(status)) return { code: "provider_refused", errorCode };
  return { code: "provider_error", errorCode };
}

const MESSAGES: Record<ReturnType<typeof refusalOf>["code"], string> = {
  provider_refused: "The AI provider refused the request.",
  provider_error: "The AI provider couldn't be reached or failed. Try again later.",
  model_refused: "The model declined to answer.",
  invalid_output: "The model's answer didn't have the expected shape.",
  output_truncated: "The model's answer was cut off at the output limit.",
};

/** Only Admin can mark a live answer safe for unreviewed external use. Direct mode is for offline tests. */
const evaluatedOf = (mode: AiDestination, c: DetailedCompletion): boolean => mode === "direct" || c.evaluated === true;

export async function callModel<T>(input: CallModelInput<T>): Promise<CallModelResult<T>> {
  const actor = input.principal;
  const ws = actor.principal.workspaceId;
  const t = input.quota;
  if (t.feature !== input.feature || t.workspaceId !== ws || (t.feature === "assistant" && t.principalId !== actor.principal.id))
    throw new Error("callModel: the quota ticket was taken for another feature, workspace or person");
  if (!OUTPUT_NAME_RE.test(input.output.name)) throw new Error(`callModel: "${input.output.name}" is not an output name`);
  const refs = checkRefs(input.refs);
  const id = newId();
  const requestId = input.requestId ?? id;
  if (!ID_RE.test(requestId)) throw new Error("callModel: a request id is an id");
  const sent = outputJsonSchema(input.output.schema);
  const unsendable = providerSchemaProblems(sent);
  if (unsendable.length) throw new Error(`callModel: output "${input.output.name}" can't be sent as structured output (${unsendable.slice(0, 3).join("; ")})`);
  const schema = { name: input.output.name, schema: sent };

  if (!spendTicket(t)) {
    await withCommandTx((tx) => countRefusal(tx, { workspaceId: ws, feature: input.feature, reason: "rate_limited" }));
    return { ok: false, code: "rate_limited", message: "This turn has used all the model calls it may make.", callId: null };
  }

  const transport = currentTransport();
  const mode = transport?.mode ?? "off";
  const admitted = await withCommandTx(async (tx) => {
    const settings = await loadAiSettings(tx, ws);
    const no = admissionRefusal(settings, input.feature, mode);
    if (no || !transport) {
      await countRefusal(tx, { workspaceId: ws, feature: input.feature, reason: no!.code as PreSendRefusal });
      return { admitted: false as const, no: no! };
    }
    const data = wrapData(input.data, { maxBytes: settings.caps.promptBytes[input.tier] });
    await tx.execute(sql`
      INSERT INTO ai_call (id, workspace_id, feature, principal_id, channel, tier, mode, request_id, refs, input_bytes, input_truncated)
      VALUES (${id}, ${ws}, ${input.feature}, ${actor.principal.id}, ${actor.channel}, ${input.tier}, ${transport.mode}, ${requestId},
              ${JSON.stringify(refs)}::jsonb, ${data.bytes}, ${data.truncated})`);
    return { admitted: true as const, data, cap: settings.caps.outputTokens[input.tier], transport };
  });
  if (!admitted.admitted) return admitted.no;
  const { data, cap } = admitted;

  const request: CompletionRequest = {
    system: input.system + DATA_RULE,
    user: [input.ask !== undefined ? wrapAsk(input.ask) : null, data.text].filter((x): x is string => x !== null).join("\n\n"),
    tier: input.tier,
    maxTokens: Math.max(1, Math.min(input.maxTokens ?? cap, cap)),
    schema,
    externalUserId: actor.principal.id,
    // One id per ledger row: Admin refuses another attempt with an already metered id and never keeps Sechura
    // answers for replay.
    requestId: id,
    ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  };

  const finish = (outcome: AiCallOutcome, f: { errorCode?: string | null; c?: DetailedCompletion; evaluated?: boolean | null } = {}) =>
    withCommandTx((tx) => tx.execute(sql`
      UPDATE ai_call SET
        outcome = ${outcome}, error_code = ${f.errorCode ?? null},
        provider = ${f.c ? providerOf(f.c.provider) : null},
        model = ${modelIdOf(f.c?.model)}, evaluated = ${f.evaluated ?? null},
        input_tokens = ${f.c?.usage.inputTokens ?? 0}, output_tokens = ${f.c?.usage.outputTokens ?? 0},
        latency_ms = ${f.c ? Math.max(0, Math.round(f.c.latencyMs)) : null}, finished_at = now()
      WHERE id = ${id}`));
  const refuse = (code: AiRefusal["code"], message: string): AiRefusal => ({ ok: false, code, message, callId: id });

  let c: DetailedCompletion;
  try {
    c = await createLlmClient({ backends: [admitted.transport.backend] }).completeDetailed(request);
  } catch (e) {
    if (e instanceof AiTransportFault) throw e;
    const r = refusalOf(e);
    await finish(r.code, { errorCode: r.errorCode });
    return refuse(r.code, MESSAGES[r.code]);
  }
  const evaluated = evaluatedOf(admitted.transport.mode, c);
  if (c.truncated) {
    await finish("output_truncated", { c, evaluated });
    return refuse("output_truncated", MESSAGES.output_truncated);
  }
  let json: unknown;
  try { json = JSON.parse(c.text); } catch { json = undefined; }
  const parsed = json === undefined ? null : input.output.schema.safeParse(json);
  if (!parsed?.success) {
    await finish("invalid_output", { c, evaluated });
    return refuse("invalid_output", MESSAGES.invalid_output);
  }
  await finish("ok", { c, evaluated });
  return {
    ok: true, value: parsed.data, callId: id, mode: admitted.transport.mode, tier: input.tier,
    model: modelIdOf(c.model), evaluated,
    usage: { inputTokens: c.usage.inputTokens, outputTokens: c.usage.outputTokens },
    latencyMs: c.latencyMs, inputTruncated: data.truncated,
  };
}
