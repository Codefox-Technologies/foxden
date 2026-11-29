import { RESEND_API } from "@codefox/shared/email/resend.ts";
import { emailSignInConfig } from "@/config/env";

/**
 * A mail key is asked about before it is saved.
 *
 * The console used to hand whatever was pasted to the server, which saved it: a made-up key read as "Working", and
 * the first anybody learned otherwise was a sign-in link that never arrived (end-to-end test, F34).
 * One request to Resend answers both questions that matter: is the key real, and is the sender's domain verified
 * on that key's account. It sends no mail.
 *
 * It refuses only what Resend itself refuses. A server with no way out to Resend, an answer nobody expected, or a
 * key that may send and nothing else (Resend will not list domains to one) is "could not check", and the save goes
 * ahead: this must never be why a working sender cannot be set.
 */

export type MailCheck =
  | { status: "ok" }
  /** Resend does not know the key. */
  | { status: "key_refused" }
  /** The key is real; the sender's domain is not verified on its account (or is not on it at all). */
  | { status: "domain_not_verified"; domain: string }
  /** No answer to go by: Resend could not be reached, said something else, or the key may only send. */
  | { status: "unchecked"; why: "unreachable" | "send_only_key" | "unexpected_answer" };

export interface VerifyMailOptions {
  fetcher?: typeof fetch;
  /** The API's base URL, for a stand-in in tests. Defaults to `RESEND_API`. */
  apiUrl?: string;
  timeoutMs?: number;
}

/** The domain of a sender written as `hello@company.com` or `Company <hello@company.com>`; "" when there is none. */
export function senderDomain(from: string): string {
  const at = from.lastIndexOf("@");
  return at === -1 ? "" : from.slice(at + 1).replace(/>\s*$/, "").trim().toLowerCase();
}

/**
 * Ask Resend whether `apiKey` is real and, when a sender is given, whether its domain is verified for that key.
 * Never throws for a network or HTTP problem, and never carries the key or Resend's own words in its answer.
 */
export async function verifyMailSender(
  input: { apiKey: string; from?: string | null },
  opts: VerifyMailOptions = {},
): Promise<MailCheck> {
  const fetcher = opts.fetcher ?? fetch;
  let response: Response;
  try {
    // A hundred is the most Resend lists at once, and far more domains than an account has.
    response = await fetcher(`${(opts.apiUrl ?? RESEND_API).replace(/\/+$/, "")}/domains?limit=100`, {
      method: "GET",
      headers: { authorization: `Bearer ${input.apiKey}`, accept: "application/json" },
      // The same ten seconds the sign-in mail gives Resend: an Owner is waiting on this form.
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
  } catch {
    return { status: "unchecked", why: "unreachable" };
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { name?: unknown; message?: unknown } | null;
    const name = typeof body?.name === "string" ? body.name : "";
    const message = typeof body?.message === "string" ? body.message : "";
    // A key made for sending only is a real key: Resend refuses it this list and nothing else.
    if (name === "restricted_api_key") return { status: "unchecked", why: "send_only_key" };
    // Resend has answered a key it does not know with 400, 401 and 403 over time; the words are what say it.
    if (response.status === 401 || response.status === 403 || /api key/i.test(`${name} ${message}`)) {
      return { status: "key_refused" };
    }
    return { status: "unchecked", why: "unexpected_answer" };
  }

  const domain = input.from ? senderDomain(input.from) : "";
  if (!domain) return { status: "ok" };

  const body = (await response.json().catch(() => null)) as { data?: unknown; has_more?: unknown } | null;
  if (!body || !Array.isArray(body.data)) return { status: "unchecked", why: "unexpected_answer" };
  // A verified domain covers its own addresses; a name under it is given the benefit of the doubt, since refusing
  // a sender Resend would have delivered is the worse mistake.
  const verified = body.data.some((row: { name?: unknown; status?: unknown }) => {
    const name = typeof row?.name === "string" ? row.name.toLowerCase() : "";
    return row?.status === "verified" && name !== "" && (domain === name || domain.endsWith(`.${name}`));
  });
  if (verified) return { status: "ok" };
  // More domains than one page holds, and this one was not on it: not known either way.
  if (body.has_more === true) return { status: "unchecked", why: "unexpected_answer" };
  return { status: "domain_not_verified", domain };
}

/** What the email form is told: a refusal in a plain sentence, or a go-ahead with a note when nothing was checked. */
export type EmailSetVerdict = { refused: string; note?: undefined } | { refused: null; note: string };

/**
 * The check for the console's `email-set` operation, from the parameters the form produced. The form may give a new
 * key, a new sender or both; whichever it leaves out is the one Admin holds now, so a new sender is checked against
 * the key in use and a new key against the sender in use.
 */
export async function checkEmailSet(
  params: { apiKey?: unknown; from?: unknown },
  opts: VerifyMailOptions & { current?: { apiKey: string; from: string } | null } = {},
): Promise<EmailSetVerdict> {
  const current = opts.current === undefined ? emailSignInConfig() : opts.current;
  const apiKey = typeof params.apiKey === "string" && params.apiKey ? params.apiKey : current?.apiKey;
  const from = typeof params.from === "string" && params.from ? params.from : current?.from;
  // A new sender with no key anywhere to ask with: the server decides, as before.
  if (!apiKey) return { refused: null, note: "" };

  const check = await verifyMailSender({ apiKey, from }, opts);
  switch (check.status) {
    case "ok":
      return { refused: null, note: "" };
    case "key_refused":
      return { refused: "Resend did not accept that key. Check it in your Resend account and paste it again. Nothing was changed." };
    case "domain_not_verified":
      return {
        refused:
          `Resend has not verified ${check.domain} for this key, so mail from that address would not be delivered. ` +
          "Verify the domain in Resend, or use a sender on a domain that is verified. Nothing was changed.",
      };
    case "unchecked":
      return {
        refused: null,
        note:
          check.why === "send_only_key"
            ? " This key may only send, so Resend would not say whether the sender's domain is verified."
            : " Resend could not be asked from this server, so the key was not checked.",
      };
  }
}
