import { RESEND_API } from "@codefox/shared/email/resend.ts";
import { emailSignInConfig } from "@/config/env";

/**
 * One request to Resend, which sends no mail: is the key real, and is the sender's domain verified on its
 * account. Refuses only what Resend itself refuses. A server that cannot reach Resend, an unexpected answer or
 * a send-only key is "could not check", and the save goes ahead.
 */

export type MailCheck =
  | { status: "ok" }
  | { status: "key_refused" }
  /** Or it is not on the account at all. */
  | { status: "domain_not_verified"; domain: string }
  | { status: "unchecked"; why: "unreachable" | "send_only_key" | "unexpected_answer" };

interface VerifyMailOptions {
  fetcher?: typeof fetch;
  apiUrl?: string;
  timeoutMs?: number;
}

export function senderDomain(from: string): string {
  const at = from.lastIndexOf("@");
  return at === -1 ? "" : from.slice(at + 1).replace(/>\s*$/, "").trim().toLowerCase();
}

/** Never throws for a network or HTTP problem, and never carries the key or Resend's own words in its answer. */
export async function verifyMailSender(
  input: { apiKey: string; from?: string | null },
  opts: VerifyMailOptions = {},
): Promise<MailCheck> {
  const fetcher = opts.fetcher ?? fetch;
  let response: Response;
  try {
    // A hundred is the most Resend lists at once.
    response = await fetcher(`${(opts.apiUrl ?? RESEND_API).replace(/\/+$/, "")}/domains?limit=100`, {
      method: "GET",
      headers: { authorization: `Bearer ${input.apiKey}`, accept: "application/json" },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
  } catch {
    return { status: "unchecked", why: "unreachable" };
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { name?: unknown; message?: unknown } | null;
    const name = typeof body?.name === "string" ? body.name : "";
    const message = typeof body?.message === "string" ? body.message : "";
    // A send-only key is a real key: Resend refuses it this list and nothing else.
    if (name === "restricted_api_key") return { status: "unchecked", why: "send_only_key" };
    // Resend has answered an unknown key with 400, 401 and 403 over time; the words are what say it.
    if (response.status === 401 || response.status === 403 || /api key/i.test(`${name} ${message}`)) {
      return { status: "key_refused" };
    }
    return { status: "unchecked", why: "unexpected_answer" };
  }

  const domain = input.from ? senderDomain(input.from) : "";
  if (!domain) return { status: "ok" };

  const body = (await response.json().catch(() => null)) as { data?: unknown; has_more?: unknown } | null;
  if (!body || !Array.isArray(body.data)) return { status: "unchecked", why: "unexpected_answer" };
  // A name under a verified domain gets the benefit of the doubt: refusing a sender Resend would have delivered
  // is the worse mistake.
  const verified = body.data.some((row: { name?: unknown; status?: unknown }) => {
    const name = typeof row?.name === "string" ? row.name.toLowerCase() : "";
    return row?.status === "verified" && name !== "" && (domain === name || domain.endsWith(`.${name}`));
  });
  if (verified) return { status: "ok" };
  // More domains than one page holds, and this one was not on it: not known either way.
  if (body.has_more === true) return { status: "unchecked", why: "unexpected_answer" };
  return { status: "domain_not_verified", domain };
}

type EmailSetVerdict = { refused: string; note?: undefined } | { refused: null; note: string };

export async function checkEmailSet(
  params: { apiKey?: unknown; from?: unknown },
  opts: VerifyMailOptions & { current?: { apiKey: string; from: string } | null } = {},
): Promise<EmailSetVerdict> {
  const current = opts.current === undefined ? emailSignInConfig() : opts.current;
  const apiKey = typeof params.apiKey === "string" && params.apiKey ? params.apiKey : current?.apiKey;
  const from = typeof params.from === "string" && params.from ? params.from : current?.from;
  // No key anywhere to ask with: the server decides.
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
