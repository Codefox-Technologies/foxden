/**
 * Everything decides by `kind`, never by a status number or a message. Client-safe.
 * - `auth`: the grant is dead. The account breaks.
 * - `forbidden`: the grant lacks a permission, or the app is not approved for this.
 * - `rate_limited`: refused before taking it. Tried again after its time.
 * - `transient`: it failed before the network took it.
 * - `in_doubt`: it was sent and the answer was lost: whether the network took it is not known.
 * - `refused`: the network refused this content. Never retried.
 * - `not_found`: the account or page is gone. The account breaks.
 */
export type ErrorKind = "auth" | "forbidden" | "rate_limited" | "transient" | "in_doubt" | "refused" | "not_found";

export const NO_FIGURES_ON_PLAN = "Not available on this plan.";

export class SocialError extends Error {
  constructor(
    readonly kind: ErrorKind,
    /** Already redacted; never a token. */
    readonly detail: string,
    readonly retryAfter?: Date,
    /** Where its answer gave one (`refusal-reasons.ts`). */
    readonly errorCode?: string,
  ) {
    super(detail);
    this.name = "SocialError";
  }
}

export const isSocialError = (err: unknown): err is SocialError => err instanceof SocialError;

export function kindOfStatus(status: number, opts: { wrote: boolean }): ErrorKind {
  if (status === 401) return "auth";
  if (status === 403) return "forbidden";
  if (status === 404 || status === 410) return "not_found";
  if (status === 429) return "rate_limited";
  if (status >= 400 && status < 500) return "refused";
  // After the body was sent, the network may have taken it.
  return opts.wrote ? "in_doubt" : "transient";
}

const LIMIT = 300;

/**
 * Anything shaped like a credential is taken out. Every `failure_detail`, `broken_detail` and `state_detail` passes
 * through it.
 */
export function redact(text: unknown, max = LIMIT): string {
  const raw = typeof text === "string" ? text : text instanceof Error ? text.message : JSON.stringify(text ?? "");
  const out = raw
    // A JWT: three base64url parts.
    .replace(/\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g, "[hidden]")
    // A bearer or basic header's value.
    .replace(/\b(Bearer|Basic|DPoP)\s+[\w.~+/=-]{8,}/gi, "$1 [hidden]")
    // key=value and "key": "value" pairs that hold a secret.
    .replace(/\b((?:access|refresh|id)_?token|access_?jwt|refresh_?jwt|client_?secret|app_?password|password|secret|api_?key)(["']?\s*[:=]\s*["']?)[^"'&\s,}]+/gi, "$1$2[hidden]")
    // An authorization code in an address.
    .replace(/([?&](?:code|state)=)[^&\s"']+/gi, "$1[hidden]")
    // A Bluesky app password: four groups of four.
    .replace(/\b[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}\b/gi, "[hidden]")
    // Any long key-like run.
    .replace(/[A-Za-z0-9_\-+/=]{40,}/g, "[hidden]")
    .replace(/\s+/g, " ")
    .trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}
