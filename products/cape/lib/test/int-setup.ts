import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyIntegrationEnvDefaults } from "@codefox/shared/testing/db-guard.ts";
import { testWorkers, workerDatabase } from "./scratch-db";
import { installTickGuard } from "./tick-guard";

// CAPE_TEST_WORKERS (`./scratch-db.ts`): a worker past the first runs on its own copy of the database, the owner's
// connection included, and so does every process a test starts from here (they inherit this environment).
const worker = Number(process.env.VITEST_POOL_ID);
if (testWorkers() > 1 && worker > 1) {
  process.env.DATABASE_URL = workerDatabase(process.env.CAPE_TEST_BASE_DATABASE_URL!, worker);
  if (process.env.CAPE_TEST_BASE_OWNER_URL) process.env.CAPE_TEST_OWNER_DATABASE_URL = workerDatabase(process.env.CAPE_TEST_BASE_OWNER_URL, worker);
}

// Every scratch directory goes in the run's root, which the run removes at the end (`./tmp-root.ts`, this config's
// globalSetup). A config without it would leave one of these per test file in /tmp, for good.
if (!process.env.CAPE_TEST_TMP_ROOT || tmpdir() !== process.env.CAPE_TEST_TMP_ROOT)
  throw new Error("Cape's integration tests need lib/test/tmp-root.ts as globalSetup: without it, their scratch directories stay in /tmp");

// Integration-test env defaults, shared with Corsac. DATABASE_URL is never
// defaulted — its absence is a hard error there.
process.env.STORAGE_DIR = mkdtempSync(join(tmpdir(), "cape-int-"));
applyIntegrationEnvDefaults(process.env, "cape-integration-test-secret-000");

// A configured Twilio driver, so the voice routes can be exercised. All four or
// none (`lib/config/env.ts`): three of them cannot both originate and verify,
// and the schema refuses the half-configured state at boot rather than at the
// first real call. None of these reach Twilio — the auth token is only ever
// used locally, to compute the signature a test then presents.
process.env.TWILIO_ACCOUNT_SID ??= "AC" + "0".repeat(32);
process.env.TWILIO_AUTH_TOKEN ??= "cape-integration-test-auth-token";
process.env.TWILIO_API_KEY_SID ??= "SK" + "0".repeat(32);
process.env.TWILIO_API_KEY_SECRET ??= "cape-integration-test-key-secret";
process.env.BASE_URL ??= "https://calls.test.invalid";

// A configured Telnyx driver too (slice 1: intake only), all four or none. The
// public key is a pair made here, so a test can sign as Telnyx would; the
// private half travels in a test-only variable that no product code reads.
// The engine still runs on Twilio: CAPE_VOICE_DRIVER is left unset.
if (!process.env.TELNYX_PUBLIC_KEY || !process.env.CAPE_TEST_TELNYX_PRIVATE_KEY) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  process.env.TELNYX_PUBLIC_KEY = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64");
  process.env.CAPE_TEST_TELNYX_PRIVATE_KEY = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
}
process.env.TELNYX_API_KEY ??= "cape-integration-test-telnyx-key";
process.env.TELNYX_TEXML_APP_ID ??= "1234567890";
process.env.TELNYX_CONNECTION_ID ??= "9876543210";

// Every integration test fails on a tick item it did not mean to break (`tick-guard.ts`).
installTickGuard();
