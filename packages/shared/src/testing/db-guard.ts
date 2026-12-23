/**
 * What stands between a destructive suite and a database somebody cares about. `assertIntegrationDatabase`
 * refuses, in this order: a run that is not `NODE_ENV=test`; an absent `TEST_DATABASE_URL` (never fall back to
 * `DATABASE_URL`); a database whose NAME is not marked test; outside ephemeral CI, one equal to `DATABASE_URL` or
 * on a non-loopback host. The caller points `DATABASE_URL` at what comes back.
 */

export interface GuardEnv {
  NODE_ENV?: string | undefined;
  TEST_DATABASE_URL?: string | undefined;
  DATABASE_URL?: string | undefined;
  CI?: string | undefined;
}

const LOOPBACK = ["localhost", "127.0.0.1", "::1"];

/** The vetted `TEST_DATABASE_URL`, or a thrown refusal naming the reason. */
export function assertIntegrationDatabase(env: GuardEnv): string {
  const testUrl = env.TEST_DATABASE_URL;
  if (env.NODE_ENV !== "test") {
    throw new Error("Integration tests require NODE_ENV=test");
  }
  if (!testUrl) {
    throw new Error("Integration tests require an explicit TEST_DATABASE_URL");
  }
  const parsed = new URL(testUrl);
  const databaseName = parsed.pathname.replace(/^\//, "");
  if (!/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error(`Refusing destructive integration tests against database ${databaseName}`);
  }
  if (env.DATABASE_URL && env.DATABASE_URL === testUrl && env.CI !== "true") {
    throw new Error("TEST_DATABASE_URL must differ from DATABASE_URL outside ephemeral CI");
  }
  if (!LOOPBACK.includes(parsed.hostname) && env.CI !== "true") {
    throw new Error("Remote integration databases require CI=true");
  }
  return testUrl;
}

/**
 * The env every integration run needs. `DATABASE_URL` is never defaulted: tests pointed at an implicit database
 * put scratch data in the wrong place.
 */
export function applyIntegrationEnvDefaults(
  env: Record<string, string | undefined>,
  appSecret: string,
): void {
  env.APP_SECRET ??= appSecret;
  // Vitest injects BASE_URL="/" (Vite's public path) before setup files run: treat it as unset.
  if (env.BASE_URL === "/") delete env.BASE_URL;
  env.BASE_URL ??= "http://localhost:3000";
  env.ORG_NAME ??= "Codefox";
  env.EMAIL_BACKEND ??= "none";
  // A test fixture: the shared env fragment deliberately has no default.
  env.ALLOWED_EMAIL_DOMAINS ??= "codefox.ai";

  if (!env.DATABASE_URL) {
    throw new Error(
      "DATABASE_URL must be set to run integration tests (point it at a disposable local database)",
    );
  }
  // An environment can export a DATABASE_URL for a real, remote database, and these suites truncate whatever they
  // are pointed at. Outside ephemeral CI, loopback only.
  assertLoopbackDatabase(env.DATABASE_URL, env.CI);
}

/** Refuses a database URL whose host is not loopback, unless `CI=true` (ephemeral CI's service containers). */
export function assertLoopbackDatabase(url: string, ci: string | undefined): void {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  } catch {
    throw new Error("DATABASE_URL is not a URL; refusing to run destructive integration tests");
  }
  if (!LOOPBACK.includes(host) && ci !== "true") {
    throw new Error(`Refusing destructive integration tests against remote host ${host} (set CI=true only in ephemeral CI)`);
  }
}
