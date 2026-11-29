import { AppError } from "@/lib/errors";

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
// The action the intro form renders with; a token minted for any other action on the same site key is refused.
export const CAPTCHA_ACTION = "visitor-session";

// Cloudflare Turnstile in front of new visitor sessions. Off unless both keys are set: a site key alone would draw a
// check the server never reads, and a secret alone would refuse every visitor.
export function captchaKeys(env: Record<string, string | undefined> = process.env): { siteKey: string; secret: string } | null {
  const siteKey = env.COMMUNICATIONS_TURNSTILE_SITE_KEY?.trim();
  const secret = env.COMMUNICATIONS_TURNSTILE_SECRET_KEY?.trim();
  return siteKey && secret ? { siteKey, secret } : null;
}

// What the page may see: the public site key, or null when the check is off.
// Hostnames a token may come from: COMMUNICATIONS_TURNSTILE_HOSTNAMES (comma-separated) when set, else BASE_URL's
// host. The widget always runs on the instance's own origin (the hosted page, or the widget's iframe), never on a
// customer's site, so one host is the normal answer.
export function captchaHostnames(env: Record<string, string | undefined> = process.env): string[] {
  const listed = (env.COMMUNICATIONS_TURNSTILE_HOSTNAMES ?? "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean);
  if (listed.length) return listed;
  try {
    return env.BASE_URL ? [new URL(env.BASE_URL).hostname.toLowerCase()] : [];
  } catch {
    return [];
  }
}

export function captchaSiteKey(env: Record<string, string | undefined> = process.env): string | null {
  return captchaKeys(env)?.siteKey ?? null;
}

// Fails closed: when the check is on, a missing token, a rejected token and an unreachable Cloudflare all refuse the
// session. A token is single-use on Cloudflare's side, so a replay fails there rather than here.
export async function verifyCaptcha(
  token: string | undefined,
  env: Record<string, string | undefined> = process.env,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const keys = captchaKeys(env);
  if (!keys) return;
  if (!token) throw new AppError("captcha_required", 400, "Complete the human check to start a conversation.");
  let outcome: { success?: unknown; action?: unknown; hostname?: unknown; metadata?: { result_with_testing_key?: unknown } };
  try {
    const response = await fetcher(VERIFY_URL, {
      method: "POST",
      body: new URLSearchParams({ secret: keys.secret, response: token }),
      signal: AbortSignal.timeout(5000),
    });
    outcome = (await response.json()) as typeof outcome;
  } catch {
    throw new AppError("captcha_unavailable", 503, "The human check could not be confirmed. Try again in a moment.");
  }
  const hostnames = captchaHostnames(env);
  // Cloudflare's test secrets answer without an action. A test secret already passes every token, so waiving the
  // action for its answers opens nothing; it only keeps local runs on the test keys working.
  const testing = outcome.metadata?.result_with_testing_key === true;
  const passed =
    outcome.success === true &&
    (outcome.action === CAPTCHA_ACTION || testing) &&
    typeof outcome.hostname === "string" &&
    hostnames.includes(outcome.hostname.toLowerCase());
  if (!passed) throw new AppError("captcha_failed", 403, "The human check did not pass. Try it again.");
}
