/**
 * The suite's one SES driver, signed with `./sigv4.ts`.
 * Never send `ListManagementOptions`: SES's list management replaces the sender's unsubscribe headers with
 * Amazon's.
 * A refusal is a `ProviderSendError`, which says whether the request could have reached Amazon. SES has no
 * idempotency key: a send it may have taken is never sent again here.
 */

import { finishMail } from "./envelope.ts";
import { answerText, ProviderSendError, unanswered, type ProviderMail } from "./provider-error.ts";
import { signAwsRequest } from "./sigv4.ts";

export const DEFAULT_SES_TIMEOUT_MS = 15_000;

export interface SesKeys {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface SesOptions {
  region: string;
  keys: SesKeys;
  /** Defaults to `https://email.<region>.amazonaws.com`: a stand-in for a test. */
  baseUrl?: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  /** The signing clock, for a test. */
  now?: () => Date;
}

export interface SesSendOptions extends SesOptions {
  /** The configuration set whose event destination carries the reports. */
  configurationSet?: string;
  /** Echoed back in every event as `mail.tags` (letters, digits, `_` and `-` only, as SES asks). */
  tags?: { name: string; value: string }[];
}

export const sesEndpoint = (region: string): string => `https://email.${region}.amazonaws.com`;

/** SES's error type: the `x-amzn-ErrorType` header before its first `:`, else the body's `__type` after its `#`. */
function errorType(response: Response, body: Record<string, unknown>): string | null {
  const header = response.headers.get("x-amzn-errortype");
  if (header) return header.split(":")[0]!.trim() || null;
  const type = typeof body.__type === "string" ? body.__type : typeof body.code === "string" ? body.code : typeof body.Code === "string" ? body.Code : "";
  return type ? type.split("#").pop()!.trim() || null : null;
}

async function call(method: "GET" | "POST", path: string, body: string | undefined, opts: SesOptions): Promise<{ status: number; json: Record<string, unknown> }> {
  const url = `${(opts.baseUrl ?? sesEndpoint(opts.region)).replace(/\/+$/, "")}${path}`;
  const signed = signAwsRequest({
    method,
    url,
    region: opts.region,
    service: "ses",
    body: body ?? "",
    accessKeyId: opts.keys.accessKeyId,
    secretAccessKey: opts.keys.secretAccessKey,
    now: opts.now?.() ?? new Date(),
    headers: body === undefined ? {} : { "content-type": "application/json" },
  });
  let response: Response;
  try {
    response = await (opts.fetcher ?? fetch)(url, { method, headers: signed.headers, body, signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_SES_TIMEOUT_MS) });
  } catch (error) {
    throw unanswered("ses", error);
  }
  const text = await answerText(response);
  let json: Record<string, unknown> = {};
  try {
    const parsed = text ? JSON.parse(text) : {};
    if (parsed && typeof parsed === "object") json = parsed as Record<string, unknown>;
  } catch {
    /* not JSON: an outage page */
  }
  if (!response.ok) {
    const words = typeof json.message === "string" ? json.message : typeof json.Message === "string" ? json.Message : text;
    throw new ProviderSendError({ provider: "ses", status: response.status, code: errorType(response, json), providerMessage: words || `HTTP ${response.status}`, reached: true });
  }
  return { status: response.status, json };
}

const utf8 = (data: string) => ({ Data: data, Charset: "UTF-8" });

/** The `SendEmail` body, exactly as it goes (a test reads it). */
export function sesSendBody(mail: ProviderMail, opts: Pick<SesSendOptions, "configurationSet" | "tags">): Record<string, unknown> {
  const finished = finishMail(mail, { byPerson: mail.byPerson });
  return {
    FromEmailAddress: mail.from,
    Destination: { ToAddresses: [mail.to] },
    ...(mail.replyTo ? { ReplyToAddresses: [mail.replyTo] } : {}),
    Content: {
      Simple: {
        Subject: utf8(finished.subject),
        Body: { Text: utf8(finished.text), Html: utf8(finished.html) },
        Headers: Object.entries(finished.headers).map(([Name, Value]) => ({ Name, Value })),
      },
    },
    ...(opts.tags?.length ? { EmailTags: opts.tags.map((t) => ({ Name: t.name, Value: t.value })) } : {}),
    ...(opts.configurationSet ? { ConfigurationSetName: opts.configurationSet } : {}),
  };
}

/** Sends one message; resolves with SES's `MessageId`, or throws `ProviderSendError`. */
export async function sendSesEmail(mail: ProviderMail, opts: SesSendOptions): Promise<{ messageId: string }> {
  const { json } = await call("POST", "/v2/email/outbound-emails", JSON.stringify(sesSendBody(mail, opts)), opts);
  return { messageId: typeof json.MessageId === "string" ? json.MessageId : "" };
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

export interface SesAccount {
  /** Out of production access: SES sends only to verified addresses. */
  sandbox: boolean;
  sendingEnabled: boolean;
  /** `HEALTHY`, `PROBATION` or `SHUTDOWN` (SES's `EnforcementStatus`), or null when it did not say. */
  health: string | null;
  /** The most messages a second (`MaxSendRate`). */
  maxSendRate: number | null;
  /** The most recipients in 24 hours, and how many SES counts already. */
  max24HourSend: number | null;
  sentLast24Hours: number | null;
}

/** `GetAccount`: what SES says of the account. Throws `ProviderSendError` (a key it does not know: 403). */
export async function sesAccount(opts: SesOptions): Promise<SesAccount> {
  const { json } = await call("GET", "/v2/email/account", undefined, opts);
  const quota = obj(json.SendQuota);
  return {
    sandbox: json.ProductionAccessEnabled !== true,
    sendingEnabled: json.SendingEnabled === true,
    health: str(json.EnforcementStatus),
    maxSendRate: num(quota.MaxSendRate),
    max24HourSend: num(quota.Max24HourSend),
    sentLast24Hours: num(quota.SentLast24Hours),
  };
}

export interface SesIdentity {
  /** SES may send from it. */
  verifiedForSending: boolean;
  /** Easy DKIM: `SUCCESS`, `PENDING`, `FAILED`, `TEMPORARY_FAILURE` or `NOT_STARTED`. */
  dkimStatus: string | null;
  dkimTokens: string[];
  /** The zone the DKIM records point into (`dkim.amazonses.com`). */
  signingHostedZone: string | null;
  mailFromDomain: string | null;
  /** The custom MAIL FROM domain: `SUCCESS`, `PENDING`, `FAILED` or `TEMPORARY_FAILURE`. */
  mailFromStatus: string | null;
}

const notFound = (error: unknown) => error instanceof ProviderSendError && error.status === 404;

/** `GetEmailIdentity` for a domain, or null when SES does not hold it. */
export async function sesIdentity(domain: string, opts: SesOptions): Promise<SesIdentity | null> {
  let json: Record<string, unknown>;
  try {
    json = (await call("GET", `/v2/email/identities/${encodeURIComponent(domain.trim().toLowerCase())}`, undefined, opts)).json;
  } catch (error) {
    if (notFound(error)) return null;
    throw error;
  }
  const dkim = obj(json.DkimAttributes);
  const mailFrom = obj(json.MailFromAttributes);
  return {
    verifiedForSending: json.VerifiedForSendingStatus === true,
    dkimStatus: str(dkim.Status),
    dkimTokens: Array.isArray(dkim.Tokens) ? dkim.Tokens.filter((t): t is string => typeof t === "string") : [],
    signingHostedZone: str(dkim.SigningHostedZone),
    mailFromDomain: str(mailFrom.MailFromDomain),
    mailFromStatus: str(mailFrom.MailFromDomainStatus),
  };
}

/** `GetConfigurationSet`: the set's name when it exists, null when SES has none of that name. */
export async function sesConfigurationSet(name: string, opts: SesOptions): Promise<{ name: string } | null> {
  try {
    const { json } = await call("GET", `/v2/email/configuration-sets/${encodeURIComponent(name)}`, undefined, opts);
    return { name: str(json.ConfigurationSetName) ?? name };
  } catch (error) {
    if (notFound(error)) return null;
    throw error;
  }
}
