import { assertIntegrationDatabase } from "@codefox/shared/testing/db-guard.ts";

// These tests write and delete rows: the shared guards refuse anything but a throwaway database on this
// machine.
process.env.DATABASE_URL = assertIntegrationDatabase(process.env);

/**
 * On purpose: without it an instance skips the handoff event, and the tests of it would silently stop
 * testing and still pass. Nothing is sent: the worker is not running.
 */
process.env.PULSE_HANDOFF_URL ??= "https://pulse.test.invalid";
process.env.PULSE_HANDOFF_SECRET ??= "integration-suite-pulse-secret-0000";

