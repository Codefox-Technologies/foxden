import { originFor } from "@codefox/shared/apps/registry.ts";
import { AI_OFF_WORDS, type AiErrorKind } from "@codefox/shared/ai";

/**
 * What Arctic says when AI is off: Codefox Admin is not connected
 * (lib/ai-core.ts).
 */
export const AI_NOT_CONNECTED = `${AI_OFF_WORDS}.`;

/**
 * The same words for text rendered as Markdown (notes, Ask). They name no key,
 * so nothing in them is read as emphasis and they are the plain words as they
 * are.
 */
export const AI_NOT_CONNECTED_MD = AI_NOT_CONNECTED;

/**
 * What Arctic says when Codefox Admin is connected but its gateway would not
 * answer now (no key for the model it routes to, AI switched off for Arctic,
 * or a limit reached): `aiReady` in lib/admin-llm.ts said no.
 */
export const AI_NOT_READY =
  "Codefox Admin is connected but would not answer Arctic's AI now: it holds no key for the model, or AI is switched off or at its limit in Codefox Admin → Usage.";

/**
 * Codefox Admin → Usage, where Arctic's routing (which model answers each
 * tier), limits and spend are set: built from the suite's origin for Admin
 * (`CODEFOX_AUTH_ORIGIN`, else `CODEFOX_APEX`), never a literal host. Null when
 * neither names one, and the words then stand without a link.
 */
export function adminUsageUrl(env: Record<string, string | undefined>): string | null {
  const origin = originFor("management", env);
  return origin ? `${origin}/usage` : null;
}

/**
 * Codefox Admin's Workspace setup page: what every product on this server has set up, what is missing and the
 * command that fixes it. Null with no Admin origin.
 */
export function adminSetupUrl(env: Record<string, string | undefined>): string | null {
  const origin = originFor("management", env);
  return origin ? `${origin}/setup` : null;
}

const USAGE = "Codefox Admin → Usage";

/**
 * Codefox Admin's own refusals, in plain words, or null when the failure is not
 * one. They arrive as `admin_<status>:<reason>` (`safeErrorCode` over Admin's
 * `{ "error": "<reason>" }`), always with a status: `admin_unconfigured:…` is
 * Arctic's own "not connected" and is not Admin speaking.
 *
 * Each of these is a decision Admin made about Arctic, so retrying changes
 * nothing; the words say where it is changed. Admin's reasons are listed in
 * products/admin's `/api/llm/complete` route, its limits module and its
 * gateway-auth.
 */
export function adminRefusal(message: string): string | null {
  if (!/^admin_\d{3}(?::|$)/.test(message)) return null;
  if (/:app_disabled\b/.test(message)) {
    return `Codefox Admin has switched AI off for Arctic. Switch it back on in ${USAGE}.`;
  }
  if (/:daily_call_limit_exceeded\b/.test(message)) {
    return `Codefox Admin's daily limit for Arctic is reached. Raise it in ${USAGE}, or try again tomorrow.`;
  }
  if (/:monthly_spend_limit_exceeded\b/.test(message)) {
    return `Codefox Admin's spend limit for Arctic is reached. Raise it in ${USAGE}.`;
  }
  if (/:(?:gateway_not_configured|provider_not_configured)\b/.test(message)) {
    return `Codefox Admin holds no key for the model it routes Arctic to. Add that key in Codefox Admin, or route Arctic to another model in ${USAGE}.`;
  }
  if (/:(?:model_has_no_provider|provider_kind_mismatch)\b/.test(message)) {
    return `Codefox Admin routes Arctic to a model it cannot call. Choose another model in ${USAGE}.`;
  }
  if (/:(?:bad_signature|no_feed_secret|unknown_app)\b/.test(message)) {
    return "Codefox Admin did not accept Arctic's signature: CODEFOX_AUTH_FEED_SECRET here must match Arctic's feed secret in Codefox Admin.";
  }
  return null;
}

/**
 * The playground's daily AI allowance, spent (lib/playground-limits.ts throws
 * `playground_ai_daily_limit:<limit>`), in plain words; null for any other
 * failure. Retrying today changes nothing, so the words say when it resets.
 */
export function playgroundAiRefusal(message: string): string | null {
  const match = /^playground_ai_daily_limit:(\d+)$/.exec(message);
  if (!match) return null;
  const limit = Number(match[1]);
  return limit > 0
    ? `You have used today's ${limit} AI ${limit === 1 ? "request" : "requests"} on the playground. The allowance resets at midnight UTC.`
    : "AI is switched off on the playground.";
}

/**
 * Translate upstream AI errors into short, actionable user-facing messages.
 * The raw codes are for server logs; users get told what to actually do about
 * it.
 *
 * Admin's own refusals come first ({@link adminRefusal}). Then the shared
 * `AiError` kind, when the caller still holds the error (`kind`): every
 * backend, whichever provider is behind it, throws the same kind for the same
 * situation. Then the code-shaped message (safeErrorCode strings from
 * @codefox/shared/ai and our own coded throws), for a failure that arrives as
 * text only.
 *
 * Every call goes through Codefox Admin's gateway (lib/ai-core.ts), so the
 * words name "the AI gateway".
 */
export function friendlyAiError(message: string, opts: { kind?: AiErrorKind | null } = {}): string {
  const refusal = adminRefusal(message) ?? playgroundAiRefusal(message);
  if (refusal) return refusal;

  const product = "the AI gateway";

  switch (opts.kind) {
    case "auth":
      return `${product} authorization failed: ask someone who can manage Arctic.`;
    case "rate_limit":
      return `${product} usage limit reached: try again later.`;
    case "overloaded":
      return `${product} is busy: try again shortly.`;
    case "refusal":
      return "The model declined to write these notes.";
    case "empty_response":
    case "output_truncated":
    case "schema_parse_failed":
      return "The AI returned an unusable reply: try again.";
  }

  if (/subscription_required|account_suspended/.test(message)) {
    return `${product} reported an account issue: ask someone who can manage Arctic.`;
  }
  if (/unauthorized|forbidden/.test(message)) {
    return `${product} authorization failed: ask someone who can manage Arctic.`;
  }
  if (/cap_exceeded|rate_limited|quota_exceeded|concurrency_exceeded/.test(message)) {
    return `${product} usage limit reached: try again later.`;
  }
  if (/request_too_large|payload_too_large/.test(message)) {
    return "The transcript is too long for enhancement.";
  }
  if (/output_malformed|schema_parse_failed|empty_response/.test(message)) {
    return "The AI returned an unusable reply: try again.";
  }
  return "Enhancement failed: try again.";
}
