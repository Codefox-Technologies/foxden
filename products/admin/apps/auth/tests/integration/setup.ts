import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertIntegrationDatabase } from "@codefox/shared/testing/db-guard.ts";

// These tests write and delete rows: `@codefox/shared/testing/db-guard.ts` refuses anything but a throwaway
// database.
process.env.DATABASE_URL = assertIntegrationDatabase(process.env);
// `@/db/client` and `@/common/crypto` both parse env on first use, so it must validate.
process.env.APP_SECRET ??= "integration-test-secret-0123456789abcdef";
process.env.HOME_ORG_ID ??= "org_codefox";
// With no Library link the gateway's file bytes go to the local volume, here a fresh directory per run.
process.env.STORAGE_DIR ??= mkdtempSync(join(tmpdir(), "admin-suite-files-"));
// `estateClients` registers only products whose origin is set; the registry and issuance suites pin these byte
// for byte.
process.env.PAMPAS_ORIGIN ??= "https://forms.codefox.ai";
process.env.CORSAC_ORIGIN ??= "https://sign.codefox.ai";
process.env.FENNEC_ORIGIN ??= "https://crm.codefox.ai";
process.env.RECALL_ORIGIN ??= "https://meet.codefox.ai";
process.env.PULSE_ORIGIN ??= "https://pulse.codefox.ai";
process.env.COMMUNICATIONS_ORIGIN ??= "https://agent.codefox.ai";
process.env.CAPE_ORIGIN ??= "https://calls.codefox.ai";
// `upsertRoutingPolicy` refuses a model whose vendor has no key here. Never reaches a vendor: no integration
// test makes a gateway call.
process.env.ANTHROPIC_API_KEY ??= "integration-test-anthropic-key";
