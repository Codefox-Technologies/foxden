import { ProviderSendError } from "@codefox/shared/email/provider-error.ts";
import { ResendError } from "@codefox/shared/email/resend.ts";

/**
 * What a failed hand-over means, so a campaign never mails a contact twice and never loses one:
 * - `stop`: the provider refused Growth itself. Nothing was taken; the campaign pauses and the message waits for the
 * resume.
 * - `slow`: too many requests. Nothing was taken; the message waits the time asked.
 * - `refused`: the provider refused this one message. Nothing was taken; never tried again.
 * - `not_sent`: the hand-over failed before the message could have been taken. Tried again later.
 * - `unknown`: it may have been taken. It stays "sending": tried again only with the same retry key, and never blind
 * over SMTP, which has none (see `send.ts`).
 */
export type Verdict = "stop" | "slow" | "refused" | "not_sent" | "unknown";

/**
 * `reputation`: the provider stopped the account, and any account refusal not recognised: never fails over. A refusal
 * of one address, and too many requests, have none.
 */
export type Cause = "outage" | "key" | "capacity" | "setup" | "reputation";

export interface Classified {
  verdict: Verdict;
  /** Never a key or a secret. */
  detail: string;
  /** How long the provider asked to wait (a 429's Retry-After), in milliseconds. */
  retryAfterMs?: number;
  cause?: Cause;
}

const ACCOUNT = new Set(["missing_api_key", "invalid_api_key", "restricted_api_key", "invalid_access", "daily_quota_exceeded", "monthly_quota_exceeded", "security_error"]);
const RESEND_KEY = new Set(["missing_api_key", "invalid_api_key", "restricted_api_key", "invalid_access"]);
const RESEND_CAPACITY = new Set(["daily_quota_exceeded", "monthly_quota_exceeded"]);

const SES_KEY = new Set(["UnrecognizedClientException", "InvalidSignatureException", "InvalidClientTokenId", "SignatureDoesNotMatch", "AccessDeniedException", "MissingAuthenticationTokenException", "ExpiredTokenException"]);
const SES_THROTTLE = new Set(["ThrottlingException", "Throttling", "TooManyRequestsException", "LimitExceededException"]);
const SES_SETUP = new Set(["MailFromDomainNotVerifiedException", "NotFoundException", "ConfigurationSetDoesNotExistException"]);
const SES_REPUTATION = new Set(["SendingPausedException", "AccountSuspendedException"]);
const SES_ADDRESS = new Set(["MessageRejected", "BadRequestException"]);

const POSTMARK_KEY = new Set(["10"]);
const POSTMARK_CAPACITY = new Set(["405"]);
const POSTMARK_SETUP = new Set(["400", "401", "412", "413", "1235", "1236"]);
const POSTMARK_ADDRESS = new Set(["300", "406"]);

/**
 * What proves an SMTP relay never had the message. nodemailer marks every socket error, unexpected close and
 * inactivity timeout `command: "CONN"` at whatever stage they come, so `CONN` alone proves nothing. A connect
 * refused, a name that did not resolve, a timeout of the setup, a TLS setup failure, or a reply to a command before
 * DATA does.
 */
const NEVER_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN"]);
const SETUP_TIMEOUTS = new Set(["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "UPGRADE_TIMEOUT"]);
const BEFORE_DATA = new Set(["EHLO", "HELO", "STARTTLS", "MAIL FROM", "RCPT TO"]);

const short = (s: string): string => s.replace(/\s+/g, " ").trim().slice(0, 200);

/** Never something shaped like a key. */
function scrub(s: string): string {
  return short(s.replace(/\b(re_|sk_|key_|Bearer\s+)[A-Za-z0-9._-]{6,}/g, "[hidden]"));
}

export function classify(err: unknown): Classified {
  if (err instanceof ProviderSendError) return err.provider === "ses" ? classifySes(err) : classifyPostmark(err);
  if (err instanceof ResendError) {
    const name = nameOf(err.body);
    const detail = scrub(err.providerMessage ?? err.message);
    if (err.status === undefined) return { verdict: "unknown", detail: detail || "The mail service did not answer.", cause: "outage" };
    if (name && RESEND_CAPACITY.has(name)) return { verdict: "stop", detail, cause: "capacity" };
    if (err.status === 401 || (name && RESEND_KEY.has(name))) return { verdict: "stop", detail, cause: "key" };
    // A 403 that is not the key (a domain Resend will not send from) is the account's setup; anything else it refuses
    // of the account and Growth does not recognise is read the cautious way.
    if (err.status === 403) return { verdict: "stop", detail, cause: name === "validation_error" ? "setup" : "reputation" };
    if (name && ACCOUNT.has(name)) return { verdict: "stop", detail, cause: "reputation" };
    if (err.status === 429) return { verdict: "slow", detail, retryAfterMs: 2000 };
    if (err.status === 400 || err.status === 422) return { verdict: "refused", detail };
    // 409: the same retry key is still being handled, or was used for another message; 5xx: the provider's own fault.
    return { verdict: "unknown", detail, cause: "outage" };
  }
  const e = err as { code?: unknown; originalCode?: unknown; timeoutType?: unknown; command?: unknown; responseCode?: unknown; message?: unknown } | null;
  const message = scrub(typeof e?.message === "string" ? e.message : String(err));
  if (e && (typeof e.code === "string" || typeof e.command === "string" || typeof e.responseCode === "number")) {
    const code = typeof e.code === "string" ? e.code : "";
    const original = typeof e.originalCode === "string" ? e.originalCode : "";
    const timeout = typeof e.timeoutType === "string" ? e.timeoutType : "";
    const command = typeof e.command === "string" ? e.command.toUpperCase() : "";
    const response = typeof e.responseCode === "number" ? e.responseCode : 0;
    if (code === "EAUTH" || command.startsWith("AUTH")) return { verdict: "stop", detail: message, cause: "key" };
    if (command === "RCPT TO" && response >= 500) return { verdict: "refused", detail: message };
    // A mail server says no more than that it refuses the sender: read the cautious way, never moved elsewhere.
    if (command === "MAIL FROM" && response >= 500) return { verdict: "stop", detail: message, cause: "reputation" };
    // Proof the relay never had it: the name, the connect, the setup, or a no before DATA.
    if (code === "EDNS" || NEVER_CONNECTED.has(original) || NEVER_CONNECTED.has(code) || SETUP_TIMEOUTS.has(timeout) || code === "ETLS") return { verdict: "not_sent", detail: message, cause: "outage" };
    if (BEFORE_DATA.has(command) && response >= 400) return { verdict: "not_sent", detail: message, cause: "outage" };
    // Anything else (a socket error, a close, a timeout at another stage, a failure in or after DATA): in doubt.
    return { verdict: "unknown", detail: message, cause: "outage" };
  }
  return { verdict: "unknown", detail: message, cause: "outage" };
}

/** A call that never answered: proof it was not taken when it never left, else in doubt. */
function unanswered(err: ProviderSendError): Classified {
  const detail = scrub(err.providerMessage) || "The mail service did not answer.";
  return err.reached ? { verdict: "unknown", detail, cause: "outage" } : { verdict: "not_sent", detail, cause: "outage" };
}

function classifySes(err: ProviderSendError): Classified {
  if (err.status === undefined) return unanswered(err);
  const detail = scrub(err.providerMessage);
  const code = err.code ?? "";
  if (SES_THROTTLE.has(code) || err.status === 429) {
    return /daily message quota|daily sending quota/i.test(err.providerMessage) ? { verdict: "stop", detail, cause: "capacity" } : { verdict: "slow", detail, retryAfterMs: 2000 };
  }
  if (SES_KEY.has(code) || err.status === 401 || err.status === 403) return { verdict: "stop", detail, cause: "key" };
  if (SES_SETUP.has(code)) return { verdict: "stop", detail, cause: "setup" };
  if (SES_REPUTATION.has(code)) return { verdict: "stop", detail, cause: "reputation" };
  if (SES_ADDRESS.has(code)) return { verdict: "refused", detail };
  if (err.status >= 500) return { verdict: "unknown", detail, cause: "outage" };
  // An account refusal not in Amazon's documented list: the cautious reading.
  return { verdict: "stop", detail, cause: "reputation" };
}

function classifyPostmark(err: ProviderSendError): Classified {
  if (err.status === undefined) return unanswered(err);
  const detail = scrub(err.providerMessage);
  const code = err.code ?? "";
  if (err.status === 429) return { verdict: "slow", detail, retryAfterMs: 2000 };
  if (err.status === 401 || POSTMARK_KEY.has(code)) return { verdict: "stop", detail, cause: "key" };
  if (POSTMARK_CAPACITY.has(code)) return { verdict: "stop", detail, cause: "capacity" };
  if (POSTMARK_SETUP.has(code)) return { verdict: "stop", detail, cause: "setup" };
  if (POSTMARK_ADDRESS.has(code)) return { verdict: "refused", detail };
  if (err.status >= 500) return { verdict: "unknown", detail, cause: "outage" };
  return { verdict: "stop", detail, cause: "reputation" };
}

function nameOf(body: string): string | null {
  try {
    const json = JSON.parse(body) as { name?: unknown };
    return typeof json.name === "string" ? json.name : null;
  } catch {
    return null;
  }
}
