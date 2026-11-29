/**
 * Pull settings-managed configuration from the app before this process reads
 * its own environment.
 *
 * The values an admin sets in the app's Settings → Install (the notetaker's
 * Google password, the transcription backend, whether to record video) are
 * stored in the app's database. This container has no database, and `config.ts`
 * freezes everything out of `process.env` the moment it is imported — so the
 * fetch has to happen first, and its results go into `process.env` rather than
 * into a new config object. Every existing consumer then keeps reading exactly
 * what it always read, and nothing downstream had to change.
 *
 * Best-effort ON PURPOSE. If the app is down, or slow, or this is a fleet whose
 * app has not been upgraded yet, the bot must still start on its own env — a
 * notetaker that refuses to boot because a settings endpoint was unreachable is
 * strictly worse than one running last-known configuration.
 *
 * Settings win over the local environment, matching the app's own precedence:
 * env seeds a deployment, and the people who own the install own it after.
 */

const TIMEOUT_MS = 5_000;

export interface RemoteConfigResult {
  applied: string[];
  /** The applied values, by key — what `remoteSettings` is filled from. */
  settings: Record<string, string>;
  /**
   * The app's own answer to "is this a Codefox-run (managed) deployment?".
   * Only a literal `true` counts: an app too old to send the field, an
   * unreachable app and a standalone bot all read as NOT managed, which is
   * what keeps Codefox content out of self-hosted calls by default.
   */
  managed: boolean;
  error?: string;
  /** The app was not there to answer (no connection, or a 5xx): worth asking again. */
  retryable?: boolean;
}

/**
 * What the app handed over at boot, for the settings `config.ts` reads ONLY
 * from the app (never from this container's own env) and for the deployment
 * mode. `boot.ts` fills it before `config.ts` is imported; a process that never
 * boots through it (tests, a bare `tsx src/server.ts`) sees the empty default.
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
    // Not an error: a bot-service run standalone (tests, a dev box, the mock
    // worker) has no app to ask and is fully configured by its own env.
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
      // Only ever set plain strings, and never let a payload introduce a key
      // shaped like something else — this writes into the process environment,
      // which is about as trusting as a config channel gets.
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

/** How long boot keeps asking an app that is not up yet. */
const BOOT_WAIT_MS = 30_000;
const BOOT_RETRY_MS = 1_000;

/**
 * `applyRemoteConfig`, asked again while the app is not there to answer.
 *
 * Compose starts the bots beside the app, not after it, so on every deploy the
 * first request lands before the app is listening and is refused. One attempt
 * meant every bot on both rings ran the whole release without its Settings →
 * Install values (the Zoom account, video recording) and read as not managed
 * (the app was listening a second or two later). Only a refused or
 * failed request and a 5xx are retried, for a bounded window inside the
 * healthcheck's start period. A 401, a 404 from an app too old to have the
 * route, or no APP_URL is an answer, and boot goes on at once.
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
