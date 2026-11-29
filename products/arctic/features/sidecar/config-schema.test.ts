import postgres from "postgres";
import { describe, expect, it, vi } from "vitest";
import { enabledServerExtensionRegistrations, enabledServerFeatureIds } from "@/features/registry.server";
import { readEnabledFeatureSchemas } from "@/lib/feature-schema";
import { createTestDatabase } from "@/tests/pg";
import { isSidecarEnabled } from "./config";

vi.mock("server-only", () => ({}));

const { loadSchemaDocuments } = await import("../../scripts/migrate.mjs");

/** Apply schema documents to a throwaway Postgres database, then hand it over. */
async function withSchema(documents: Array<{ sql: string }>, fn: (sql: postgres.Sql) => Promise<void>) {
  const testDb = await createTestDatabase();
  const sql = postgres(testDb.url, { max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      for (const document of documents) await tx.unsafe(document.sql);
    });
    await fn(sql);
  } finally {
    await sql.end();
    await testDb.drop();
  }
}

async function tableExists(sql: postgres.Sql, name: string): Promise<boolean> {
  const [row] = await sql<{ t: string | null }[]>`select to_regclass(${name})::text as t`;
  return Boolean(row?.t);
}

describe("Sidecar distribution opt-in", () => {
  it.each(["1", "true", "TRUE", " true "])("enables only for %j", (value) => {
    const env = { ARCTIC_SIDECAR_ENABLED: value };

    expect(isSidecarEnabled(env)).toBe(true);
    expect(enabledServerExtensionRegistrations(env).map(({ id }) => id)).toEqual(["sidecar"]);
    expect(enabledServerFeatureIds(env)).toEqual(["sidecar"]);
  });

  it.each([undefined, "", "0", "false", "yes", "enabled"])(
    "fails closed for %j",
    (value) => {
      const env = value === undefined ? {} : { ARCTIC_SIDECAR_ENABLED: value };

      expect(isSidecarEnabled(env)).toBe(false);
      expect(enabledServerExtensionRegistrations(env)).toEqual([]);
      expect(enabledServerFeatureIds(env)).toEqual([]);
    },
  );

  it("keeps a fresh default Arctic database free of Sidecar storage", async () => {
    await withSchema(loadSchemaDocuments({}), async (sql) => {
      expect(await tableExists(sql, "meetings")).toBe(true);
      expect(await tableExists(sql, "sidecar_sessions")).toBe(false);
    });
  });

  it("applies the Sidecar-owned schema only after explicit opt-in", async () => {
    const env = { ARCTIC_SIDECAR_ENABLED: "1" };
    const migrationDocuments = loadSchemaDocuments(env);
    const runtimeDocuments = readEnabledFeatureSchemas(env);

    expect(migrationDocuments.map((document: { id: string }) => document.id)).toEqual([
      "core",
      "sidecar",
    ]);
    expect(runtimeDocuments.map((document) => document.id)).toEqual(["sidecar"]);
    await withSchema(migrationDocuments, async (sql) => {
      expect(await tableExists(sql, "sidecar_sessions")).toBe(true);
    });
  });
});
