/**
 * A mail provider's refusal, or a failure to reach it. `status` is undefined when no answer arrived; `code` is the
 * provider's own, or null; `providerMessage` is cut, never a page of HTML.
 * `reached` is false only on proof the request never left (the name did not resolve, the connection was refused).
 * A timeout is `reached: true` with no status: the provider may have taken it.
 * For a log, never a screen.
 */

export const MAX_PROVIDER_WORDS = 300;

export type MailProvider = "ses" | "postmark";

export class ProviderSendError extends Error {
  readonly provider: MailProvider;
  readonly status: number | undefined;
  readonly code: string | null;
  readonly providerMessage: string;
  readonly reached: boolean;
  constructor(input: { provider: MailProvider; status: number | undefined; code: string | null; providerMessage: string; reached: boolean }) {
    const words = input.providerMessage.replace(/\s+/g, " ").trim().slice(0, MAX_PROVIDER_WORDS);
    super(`${input.provider} ${input.status === undefined ? "did not answer" : `answered ${input.status}`}${input.code ? ` ${input.code}` : ""}: ${words}`);
    this.name = "ProviderSendError";
    this.provider = input.provider;
    this.status = input.status;
    this.code = input.code;
    this.providerMessage = words;
    this.reached = input.reached;
  }
}

/** Network failures that prove the request never left: the name, the route, the connection. */
const NEVER_LEFT = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

function causeCode(error: unknown): string {
  let e: unknown = error;
  for (let depth = 0; depth < 4 && e && typeof e === "object"; depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && code) return code;
    e = (e as { cause?: unknown }).cause;
  }
  return "";
}

/** A `fetch` that threw, as a `ProviderSendError` with no status: reached unless it never left. */
export function unanswered(provider: MailProvider, error: unknown): ProviderSendError {
  const code = causeCode(error);
  const words = error instanceof Error ? (error.name === "TimeoutError" ? "The request timed out." : error.message) : String(error);
  return new ProviderSendError({ provider, status: undefined, code: code || null, providerMessage: code ? `${words} (${code})` : words, reached: !NEVER_LEFT.has(code) });
}

/** One recipient, the From already formatted; the driver finishes it. */
export interface ProviderMail {
  from: string;
  to: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  headers?: Record<string, string>;
  /** A person wrote and sent this mail: it leaves without the automatic-mail headers (`finishMail`). */
  byPerson?: boolean;
}

/** The most of a provider's answer read: a JSON answer is far smaller; an outage page is cut. */
export const MAX_ANSWER_CHARS = 64 * 1024;

/** A provider's answer as text, cut at `MAX_ANSWER_CHARS` (a refusal's words are cut again to `MAX_PROVIDER_WORDS`). */
export async function answerText(response: Response): Promise<string> {
  return (await response.text().catch(() => "")).slice(0, MAX_ANSWER_CHARS);
}
