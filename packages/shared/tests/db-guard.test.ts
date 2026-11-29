import { describe, expect, it } from "vitest";
import { applyIntegrationEnvDefaults, assertIntegrationDatabase } from "../src/testing/db-guard.ts";

/**
 * What this guard prevents: running the DESTRUCTIVE integration suite — which
 * writes and deletes rows — against a database that is not a throwaway test
 * one. Every case below is a way that has nearly happened; each must stay a
 * thrown refusal rather than a warning, because the suite runs before anyone
 * reads the output.
 */

const OK = {
  NODE_ENV: "test",
  TEST_DATABASE_URL: "postgres://u:p@localhost:5432/fennec_test",
  DATABASE_URL: "postgres://u:p@localhost:5432/fennec_dev",
  CI: undefined,
};

describe("assertIntegrationDatabase", () => {
  it("returns the test URL when every guard passes", () => {
    expect(assertIntegrationDatabase(OK)).toBe(OK.TEST_DATABASE_URL);
  });

  it("refuses to run outside NODE_ENV=test", () => {
    expect(() => assertIntegrationDatabase({ ...OK, NODE_ENV: "development" })).toThrow(/NODE_ENV=test/);
  });

  it("refuses an absent TEST_DATABASE_URL rather than falling back to DATABASE_URL", () => {
    expect(() => assertIntegrationDatabase({ ...OK, TEST_DATABASE_URL: undefined })).toThrow(
      /explicit TEST_DATABASE_URL/,
    );
  });

  it("refuses a database whose name is not marked test — the production-name case", () => {
    for (const name of ["fennec", "fennec_prod", "postgres", "testing", "latest"]) {
      expect(() =>
        assertIntegrationDatabase({ ...OK, TEST_DATABASE_URL: `postgres://u:p@localhost:5432/${name}` }),
      ).toThrow(new RegExp(`Refusing destructive integration tests against database ${name}`));
    }
  });

  it("accepts the test-marked name shapes, in any case", () => {
    for (const name of ["test", "fennec_test", "test_fennec", "a_test_b", "FENNEC_TEST"]) {
      const url = `postgres://u:p@localhost:5432/${name}`;
      expect(assertIntegrationDatabase({ ...OK, TEST_DATABASE_URL: url })).toBe(url);
    }
  });

  it("refuses TEST_DATABASE_URL pointed at the same database as DATABASE_URL", () => {
    expect(() => assertIntegrationDatabase({ ...OK, DATABASE_URL: OK.TEST_DATABASE_URL })).toThrow(
      /must differ from DATABASE_URL/,
    );
  });

  it("allows that overlap only in ephemeral CI, where the database is the throwaway one", () => {
    expect(assertIntegrationDatabase({ ...OK, DATABASE_URL: OK.TEST_DATABASE_URL, CI: "true" })).toBe(
      OK.TEST_DATABASE_URL,
    );
  });

  it("refuses a remote host — a test-named database on a real server is still a real server", () => {
    const remote = "postgres://u:p@db.codefox.ai:5432/fennec_test";
    expect(() => assertIntegrationDatabase({ ...OK, TEST_DATABASE_URL: remote })).toThrow(/require CI=true/);
    expect(assertIntegrationDatabase({ ...OK, TEST_DATABASE_URL: remote, CI: "true" })).toBe(remote);
  });

  it("treats only the literal 'true' as CI — an unrelated truthy value does not unlock the remote host", () => {
    expect(() =>
      assertIntegrationDatabase({
        ...OK,
        TEST_DATABASE_URL: "postgres://u:p@db.codefox.ai:5432/fennec_test",
        CI: "1",
      }),
    ).toThrow(/require CI=true/);
  });
});

describe("applyIntegrationEnvDefaults", () => {
  it("refuses to run with no DATABASE_URL rather than defaulting one", () => {
    expect(() => applyIntegrationEnvDefaults({}, "secret")).toThrow(/DATABASE_URL must be set/);
  });

  it("refuses the attack: an environment that exports a remote production DATABASE_URL", () => {
    // A cloud session exported DATABASE_URL for a Neon database; Corsac, Pampas and Cape's suites truncate what they get.
    const remote = "postgresql://owner:pw@ep-example-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require";
    expect(() => applyIntegrationEnvDefaults({ DATABASE_URL: remote }, "secret")).toThrow(/remote host/);
    // Ephemeral CI's service container is reached by name, and CI says so.
    expect(() => applyIntegrationEnvDefaults({ DATABASE_URL: "postgres://c:c@postgres:5432/corsac_test", CI: "true" }, "secret")).not.toThrow();
    expect(() => applyIntegrationEnvDefaults({ DATABASE_URL: "postgres://c:c@[::1]:5432/corsac_test" }, "secret")).not.toThrow();
  });

  it("fills the defaults without overwriting what the runner already set", () => {
    const env: Record<string, string | undefined> = {
      DATABASE_URL: "postgres://u:p@localhost:5432/y_test",
      BASE_URL: "http://127.0.0.1:4000",
      APP_SECRET: "set-by-the-runner",
    };
    applyIntegrationEnvDefaults(env, "product-default-secret");
    expect(env).toMatchObject({
      APP_SECRET: "set-by-the-runner",
      BASE_URL: "http://127.0.0.1:4000",
      ORG_NAME: "Codefox",
      EMAIL_BACKEND: "none",
    });
  });
});
