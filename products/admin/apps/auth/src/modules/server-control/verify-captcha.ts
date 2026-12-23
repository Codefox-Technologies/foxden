/**
 * A made-up secret would wall every respondent, so it is asked about before it is saved, with a token that
 * cannot be valid: a real secret answers `invalid-input-response`, a made-up one `invalid-input-secret`.
 * hCaptcha also checks the site key; Turnstile cannot from a server.
 * Refuses only what the provider refuses: no answer, or an unexpected one, goes ahead with a note. Pampas runs
 * the same check (products/pampas/lib/anti-spam/captcha-keys.ts).
 */

const VERIFY_URL = {
  turnstile: "https://challenges.cloudflare.com/turnstile/v0/siteverify",
  hcaptcha: "https://api.hcaptcha.com/siteverify",
} as const;

type CaptchaSetVerdict = { refused: string | null; note: string };

export async function checkCaptchaSet(
  params: { provider?: unknown; siteKey?: unknown; secret?: unknown },
  opts: { fetcher?: typeof fetch; timeoutMs?: number } = {},
): Promise<CaptchaSetVerdict> {
  const provider = params.provider === "hcaptcha" ? "hcaptcha" : params.provider === "turnstile" ? "turnstile" : null;
  if (!provider || typeof params.secret !== "string" || typeof params.siteKey !== "string") return { refused: null, note: "" };
  const name = provider === "turnstile" ? "Cloudflare" : "hCaptcha";
  const body = new URLSearchParams({ secret: params.secret, response: "admin-key-check" });
  if (provider === "hcaptcha") body.set("sitekey", params.siteKey);
  let codes: string[];
  try {
    const res = await (opts.fetcher ?? fetch)(VERIFY_URL[provider], { method: "POST", body, signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) });
    const json = (await res.json().catch(() => ({}))) as { "error-codes"?: unknown };
    codes = Array.isArray(json["error-codes"]) ? json["error-codes"].filter((c): c is string => typeof c === "string") : [];
  } catch {
    return { refused: null, note: ` ${name} could not be asked about the keys just now, so they were saved unchecked.` };
  }
  if (codes.includes("invalid-input-secret") || codes.includes("missing-input-secret")) {
    return { refused: `${name} does not know that secret key. Copy it again from the widget's page. Nothing was changed.`, note: "" };
  }
  if (codes.includes("sitekey-secret-mismatch")) return { refused: "That site key and secret key belong to different hCaptcha sites. Nothing was changed.", note: "" };
  if (codes.includes("invalid-input-response")) return { refused: null, note: "" };
  return { refused: null, note: ` ${name} gave no answer to go by, so the keys were saved unchecked.` };
}
