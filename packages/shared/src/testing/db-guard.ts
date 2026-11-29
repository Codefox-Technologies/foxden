/**
 * Integration-test setup guards — the things that stand between a destructive
 * suite and a database somebody cares about.
 *
 * `assertIntegrationDatabase` is Fennec's and Admin's;
 * `applyIntegrationEnvDefaults` is Corsac's and Pampas'. Fennec wrote the first and
 * Admin copied it verbatim ("same guards, same order"); this is the one copy.
 *
 * It refuses, in this order:
 *  1. a run that is not `NODE_ENV=test`;
 *  2. an absent `TEST_DATABASE_URL` — never fall back to `DATABASE_URL`;
 *  3. a database whose NAME is not marked test (`test`, `foo_test`, `test_x`);
 *  4. a `TEST_DATABASE_URL` equal to `DATABASE_URL`, outside ephemeral CI;
 *  5. a non-loopback host, outside ephemeral CI.
 *
 * Env arrives as an argument (this package reads no `process.env`), and the
 * caller — not this function — points `DATABASE_URL` at what comes back, so
 * the assignment stays visible in each product's setup file.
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
 * The other half of an integration setup file, which Corsac and Pampas had
 * written out twice: the env every integration run needs present, and the
 * refusal that matters — `DATABASE_URL` is never defaulted, because pointing
 * integration tests at an implicit database is how scratch data ends up in the
 * wrong place. A product keeps only what is its own (its secret string, where
 * its object store writes).
 */
export function applyIntegrationEnvDefaults(
  env: Record<string, string | undefined>,
  appSecret: string,
): void {
  env.APP_SECRET ??= appSecret;
  // Vitest mirrors Vite's import.meta.env onto process.env, injecting
  // BASE_URL="/" (Vite's base public path) before setup files run — treat
  // that injected value as unset so the default below applies.
  if (env.BASE_URL === "/") delete env.BASE_URL;
  env.BASE_URL ??= "http://localhost:3000";
  env.ORG_NAME ??= "Codefox";
  env.EMAIL_BACKEND ??= "none";
  // A test fixture, not a default: the suite's fragment has none (env/index.ts signInDomainsShape).
  env.ALLOWED_EMAIL_DOMAINS ??= "codefox.ai";

  if (!env.DATABASE_URL) {
    throw new Error(
      "DATABASE_URL must be set to run integration tests (point it at a disposable local database)",
    );
  }
  // An environment can export a DATABASE_URL for a real, remote database (a cloud session did),
  // and these suites truncate whatever they are pointed at. Outside ephemeral CI, loopback only.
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
