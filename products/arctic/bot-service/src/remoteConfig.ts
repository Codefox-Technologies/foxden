/**
 * The app's settings go into `process.env` before `config.ts` freezes it. Best effort on purpose: with the app
 * down or too old, the bot must still start on its own environment. Settings win over the local environment,
 * as in the app.
 */

const TIMEOUT_MS = 5_000;

export interface RemoteConfigResult {
  applied: string[];
  settings: Record<string, string>;
  /**
   * Only a literal `true` counts: an old app, an unreachable one and a standalone bot all read as not managed,
   * which keeps Codefox content out of self-hosted calls.
   */
  managed: boolean;
  error?: string;
  /** The app was not there to answer (no connection, or a 5xx). */
  retryable?: boolean;
}

/**
 * For the settings `config.ts` reads only from the app, never from this container's own env. Filled by
 * `boot.ts` before `config.ts` is imported; empty in any other process.
 */
export const remoteSettings: { managed: boolean; settings: Record<string, string> } = {
  managed: false,
  settings: {},
};

export async function applyRemoteConfig(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<RemoteConfigResult> {
  const appUrl = env.APP_URL?.trim() || env.PUBLIC_BASE_URL?.trim();
  const secret = env.BOT_SERVICE_SECRET?.trim();
  if (!appUrl || !secret) {
    // Not an error: a standalone bot-service has no app to ask.
    return { applied: [], settings: {}, managed: false, error: "no APP_URL or BOT_SERVICE_SECRET set" };
  }

  try {
    const res = await fetchImpl(`${appUrl.replace(/\/+$/, "")}/api/bot-config`, {
      headers: { "x-bot-secret": secret },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      return {
        applied: [],
        settings: {},
        managed: false,
        error: `app returned ${res.status}`,
        retryable: res.status >= 500,
      };
    }

    const body = (await res.json()) as { env?: Record<string, unknown>; managed?: unknown };
    const managed = body?.managed === true;
    const incoming = body?.env;
    if (!incoming || typeof incoming !== "object") {
      return { applied: [], settings: {}, managed, error: "app returned no env block" };
    }

    const applied: string[] = [];
    const settings: Record<string, string> = {};
    for (const [key, value] of Object.entries(incoming)) {
      // Only plain strings under expected key shapes: this writes into the process environment.
      if (typeof value !== "string") continue;
      if (!/^[A-Z][A-Z0-9_]*$/.test(key)) continue;
      env[key] = value;
      settings[key] = value;
      applied.push(key);
    }
    return { applied, settings, managed };
  } catch (err) {
    return {
      applied: [],
      settings: {},
      managed: false,
      error: err instanceof Error ? err.message : "fetch failed",
      retryable: true,
    };
  }
}

const BOOT_WAIT_MS = 30_000;
const BOOT_RETRY_MS = 1_000;

/**
 * Compose starts the bots beside the app, so the first request often lands before it listens. Only a refused
 * request and a 5xx are retried, within the healthcheck's start period; a 401, a 404 or no APP_URL is an
 * answer.
 */
export async function applyRemoteConfigAtBoot(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
  waitMs: number = BOOT_WAIT_MS,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => number = Date.now,
): Promise<RemoteConfigResult & { attempts: number }> {
  const deadline = now() + waitMs;
  let attempts = 1;
  let result = await applyRemoteConfig(env, fetchImpl);
  while (result.retryable && now() < deadline) {
    await sleep(BOOT_RETRY_MS);
    attempts += 1;
    result = await applyRemoteConfig(env, fetchImpl);
  }
  return { ...result, attempts };
}
