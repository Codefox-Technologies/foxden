import { afterAll } from "vitest";
import { applyIntegrationEnvDefaults, assertIntegrationDatabase } from "@codefox/shared/testing/db-guard.ts";
import { closeDb } from "@/lib/db/client";

// DATABASE_URL is the disposable database `npm run db:test` printed, or CI's service. It is never
// defaulted (the shared defaults refuse its absence), and the shared guard refuses one whose name is
// not marked test, or that is not on loopback outside CI.
applyIntegrationEnvDefaults(process.env, "library-integration-test-secret-0");
// The shared defaults name EMAIL_BACKEND=none for the products whose mail goes through the shared transport's mailbox.
// Library infers its backend from the keys a test sets (lib/config/env.ts `email()`), and its mail tests set Resend's
// against a stand-in, so the default would switch them off. A test that wants none says so itself.
if (process.env.EMAIL_BACKEND === "none") delete process.env.EMAIL_BACKEND;
assertIntegrationDatabase({ NODE_ENV: process.env.NODE_ENV, TEST_DATABASE_URL: process.env.DATABASE_URL, CI: process.env.CI });

afterAll(closeDb);
