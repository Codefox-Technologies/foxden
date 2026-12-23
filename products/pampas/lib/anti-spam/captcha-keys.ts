import { eq } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { decryptSecret } from "@/lib/crypto/secretbox";
import { db } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";

export type CaptchaProvider = "turnstile" | "hcaptcha";
export const CAPTCHA_PROVIDERS: readonly CaptchaProvider[] = ["turnstile", "hcaptcha"];

type CaptchaSource = "server" | "pampas";
interface CaptchaKeys { provider: CaptchaProvider; siteKey: string; secret: string; source: CaptchaSource }

/** How long the saved row is answered from memory. A save here forgets it at once; the worker sees it within this. */
const STORED_TTL_MS = 15_000;
let stored: { at: number; keys: CaptchaKeys | null } | null = null;

/** The server's keys, when all three are set (env.ts refuses to boot with only some). */
export function serverCaptchaKeys(): CaptchaKeys | null {
  const e = env();
  return e.CAPTCHA_PROVIDER && e.CAPTCHA_SITE_KEY && e.CAPTCHA_SECRET
    ? { provider: e.CAPTCHA_PROVIDER, siteKey: e.CAPTCHA_SITE_KEY, secret: e.CAPTCHA_SECRET, source: "server" }
    : null;
}

async function readStored(): Promise<CaptchaKeys | null> {
  const [row] = await db
    .select({ provider: instanceSettings.captchaProvider, siteKey: instanceSettings.captchaSiteKey, secretEnc: instanceSettings.captchaSecretEnc })
    .from(instanceSettings)
    .where(eq(instanceSettings.id, "default"))
    .limit(1);
  if (!row?.provider || !row.siteKey || !row.secretEnc) return null;
  try {
    return { provider: row.provider, siteKey: row.siteKey, secret: decryptSecret(row.secretEnc), source: "pampas" };
  } catch {
    // Sealed under an APP_SECRET this server no longer has: as good as unset, and said once per read.
    console.warn("[captcha] the keys saved in Settings cannot be read with this server's APP_SECRET; save them again");
    return null;
  }
}

/** The keys in use: the server's, else the ones saved in Pampas' settings, else none. */
export async function captchaKeys(): Promise<CaptchaKeys | null> {
  const server = serverCaptchaKeys();
  if (server) return server;
  if (stored && Date.now() - stored.at < STORED_TTL_MS) return stored.keys;
  const keys = await readStored();
  stored = { at: Date.now(), keys };
  return keys;
}

/** After a save or a clear in this process, so the next request reads the row again. */
export function forgetStoredCaptchaKeys(): void {
  stored = null;
}

const VERIFY_URL: Record<CaptchaProvider, string> = {
  turnstile: "https://challenges.cloudflare.com/turnstile/v0/siteverify",
  hcaptcha: "https://api.hcaptcha.com/siteverify",
};

export function captchaVerifyUrl(provider: CaptchaProvider): string {
  return VERIFY_URL[provider];
}

type CaptchaKeyCheck = { status: "ok" } | { status: "secret_refused" } | { status: "mismatch" } | { status: "unchecked" };

/**
 * A token that cannot be valid tells a real secret (`invalid-input-response`) from a made-up
 * one (`invalid-input-secret`).
 * Refuses only what the provider refuses. No answer, or an unexpected one, is `unchecked` and the save goes ahead:
 * this must never be why working keys cannot be saved.
 */
export async function checkCaptchaKeys(
  input: { provider: CaptchaProvider; siteKey: string; secret: string },
  opts: { fetcher?: typeof fetch; timeoutMs?: number } = {},
): Promise<CaptchaKeyCheck> {
  const body = new URLSearchParams({ secret: input.secret, response: "pampas-key-check" });
  if (input.provider === "hcaptcha") body.set("sitekey", input.siteKey);
  let codes: string[];
  try {
    const res = await (opts.fetcher ?? fetch)(VERIFY_URL[input.provider], { method: "POST", body, signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) });
    const json = (await res.json().catch(() => ({}))) as { "error-codes"?: unknown };
    codes = Array.isArray(json["error-codes"]) ? json["error-codes"].filter((c): c is string => typeof c === "string") : [];
  } catch {
    return { status: "unchecked" };
  }
  if (codes.includes("invalid-input-secret") || codes.includes("missing-input-secret")) return { status: "secret_refused" };
  if (codes.includes("sitekey-secret-mismatch")) return { status: "mismatch" };
  if (codes.includes("invalid-input-response")) return { status: "ok" };
  return { status: "unchecked" };
}
