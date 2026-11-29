import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertIntegrationDatabase } from "@codefox/shared/testing/db-guard.ts";

// The guards — NODE_ENV, an explicit test URL, a test-marked database name, a
// loopback host — are `@codefox/shared/testing/db-guard.ts`, which Fennec's
// integration setup uses too. These tests write and delete rows, so every one
// of those refusals is a reason not to point this at anything but a throwaway
// database.
process.env.DATABASE_URL = assertIntegrationDatabase(process.env);
// `@/db/client` and `@/common/crypto` both parse env on first use; the suite
// never exercises crypto against real data, but env must still validate.
process.env.APP_SECRET ??= "integration-test-secret-0123456789abcdef";
process.env.HOME_ORG_ID ??= "org_codefox";
// The gateway's file bytes go through `productObjectStore("management")`; with no Library link that
// is the local volume, here a fresh directory per run.
process.env.STORAGE_DIR ??= mkdtempSync(join(tmpdir(), "admin-suite-files-"));
// The estate client registry registers only products whose origin is set
// (`estateClients`); these are production's, which the registry and issuance
// suites pin byte for byte.
process.env.PAMPAS_ORIGIN ??= "https://forms.codefox.ai";
process.env.CORSAC_ORIGIN ??= "https://sign.codefox.ai";
process.env.FENNEC_ORIGIN ??= "https://crm.codefox.ai";
process.env.RECALL_ORIGIN ??= "https://meet.codefox.ai";
process.env.PULSE_ORIGIN ??= "https://pulse.codefox.ai";
process.env.COMMUNICATIONS_ORIGIN ??= "https://agent.codefox.ai";
process.env.CAPE_ORIGIN ??= "https://calls.codefox.ai";
// `upsertRoutingPolicy` refuses a model whose vendor has no key here, so the
// policy suite needs one present to exercise anything past that guard. Never
// reaches a vendor: no integration test makes a gateway call.
process.env.ANTHROPIC_API_KEY ??= "integration-test-anthropic-key";
