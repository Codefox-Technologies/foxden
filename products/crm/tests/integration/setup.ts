import { assertIntegrationDatabase } from "@codefox/shared/testing/db-guard.ts";

// The guards — NODE_ENV, an explicit test URL, a test-marked database name, a
// loopback host — are `@codefox/shared/testing/db-guard.ts`, which Admin's
// integration setup uses too. These tests write and delete rows, so every one
// of those refusals is a reason not to point this at anything but a throwaway
// database.
process.env.DATABASE_URL = assertIntegrationDatabase(process.env);

/**
 * The Pulse handoff is configured for the suite, deliberately.
 *
 * These tests have always exercised the configured path — `journeys.test.ts`
 * (f) asserts the `pulse.opportunity_qualified` job lands in the outbox — but
 * they did it by accident, because the enqueue was unconditional. Now that an
 * instance with no Pulse skips the event, a suite with no Pulse variables
 * would silently stop testing the handoff at all and still pass.
 *
 * Naming them here keeps that test meaningful. Nothing is sent: the worker is
 * not running, so these are only read by `features.pulseHandoff()`.
 */
process.env.PULSE_HANDOFF_URL ??= "https://pulse.test.invalid";
process.env.PULSE_HANDOFF_SECRET ??= "integration-suite-pulse-secret-0000";

