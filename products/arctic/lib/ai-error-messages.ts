import { originFor } from "@codefox/shared/apps/registry.ts";
import { AI_OFF_WORDS, type AiErrorKind } from "@codefox/shared/ai";

/** Names no key, because the same words are rendered as Markdown. */
export const AI_NOT_CONNECTED = `${AI_OFF_WORDS}.`;

/**
 * Admin is connected but its gateway would not answer now: no key for the model, AI switched off for Arctic,
 * or a limit reached.
 */
export const AI_NOT_READY =
  "Codefox Admin is connected but would not answer Arctic's AI now: it holds no key for the model, or AI is switched off or at its limit in Foxden Admin → AI.";

/** Null when neither CODEFOX_AUTH_ORIGIN nor CODEFOX_APEX is set; never a literal host. */
export function adminUsageUrl(env: Record<string, string | undefined>): string | null {
  const origin = originFor("management", env);
  return origin ? `${origin}/usage` : null;
}

/** Null with no Admin origin. */
export function adminSetupUrl(env: Record<string, string | undefined>): string | null {
  const origin = originFor("management", env);
  return origin ? `${origin}/setup` : null;
}

const USAGE = "Foxden Admin → AI";

/**
 * Null when the failure is not Admin's refusal. Those arrive as `admin_<status>:<reason>`;
 * `admin_unconfigured:…` is Arctic's own "not connected". Retrying changes nothing, so the words say where to
 * change it. The reasons are listed in Admin's `/api/llm/complete` route, its limits module and its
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
  if (/:person_daily_call_limit_exceeded\b/.test(message)) {
    return "You have reached your own daily AI limit across every product. Try again tomorrow, or ask an Owner to raise it in Codefox Admin.";
  }
  if (/:person_monthly_spend_limit_exceeded\b/.test(message)) {
    return "You have reached your own AI spend limit across every product. Ask an Owner to raise it in Codefox Admin.";
  }
  if (/:total_monthly_spend_limit_exceeded\b/.test(message)) {
    return "This workspace has reached its total AI spend limit for the month. An Owner can raise it in Codefox Admin, up to the plan's limit.";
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

/** The playground's daily allowance is spent (`playground_ai_daily_limit:<limit>`); null for any other failure. */
export function playgroundAiRefusal(message: string): string | null {
  const match = /^playground_ai_daily_limit:(\d+)$/.exec(message);
  if (!match) return null;
  const limit = Number(match[1]);
  return limit > 0
    ? `You have used today's ${limit} AI ${limit === 1 ? "request" : "requests"} on the playground. The allowance resets at midnight UTC.`
    : "AI is switched off on the playground.";
}

/**
 * Order matters: Admin's own refusals, then the shared `AiError` kind, then the code-shaped message, for a
 * failure that arrives as text only. The raw codes are for server logs.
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
