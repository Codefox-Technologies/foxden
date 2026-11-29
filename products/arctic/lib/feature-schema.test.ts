import postgres from "postgres";
import { afterAll, describe, expect, it, vi } from "vitest";
import { featureConfigWarnings, isFeatureEnabled, readEnabledFeatureSchemas } from "./feature-schema";
import { createTestDatabase } from "../tests/pg";

// The harness's drop() closes lib/db's pool, which imports "server-only".
vi.mock("server-only", () => ({}));

const { loadSchemaDocuments } = await import("../scripts/migrate.mjs");

type Env = Record<string, string | undefined>;

const testDb = await createTestDatabase();
const sql = postgres(testDb.url, { max: 1, onnotice: () => {} });
afterAll(async () => {
  await sql.end();
  await testDb.drop();
});

/** A fresh schema per case, so one case's tables never answer for another's. */
async function applied(env: Env): Promise<{ ids: string[]; tables: string[] }> {
  const documents = loadSchemaDocuments(env) as { id: string; sql: string }[];
  const schema = `case_${Math.random().toString(36).slice(2, 10)}`;
  await sql.begin(async (tx) => {
    await tx.unsafe(`create schema ${schema}; set local search_path = ${schema}`);
    for (const document of documents) await tx.unsafe(document.sql);
  });
  const tables = await sql<{ table_name: string }[]>`
    select table_name from information_schema.tables where table_schema = ${schema}`;
  return { ids: documents.map((d) => d.id), tables: tables.map((t) => t.table_name) };
}

const enabledIds = (env: Env) =>
  ["sidecar", "brand-moment", "agent-assist"].filter((id) => isFeatureEnabled(id, env));

describe("distribution feature schemas", () => {
  it("fails closed for an extension absent from the distribution manifest", () => {
    expect(isFeatureEnabled("not-installed", { ARCTIC_UNKNOWN_ENABLED: "1" })).toBe(false);
    expect(isFeatureEnabled("not-installed", { ARCTIC_FEATURES: "not-installed" })).toBe(false);
  });

  it("applies only the core schema when no distribution extension is enabled", async () => {
    const { ids, tables } = await applied({});
    expect(ids).toEqual(["core"]);
    expect(readEnabledFeatureSchemas({})).toEqual([]);
    expect(tables).toContain("meetings");
    expect(tables.filter((t) => t.startsWith("sidecar_"))).toEqual([]);
  });

  it("applies every feature schema cleanly over the core one", async () => {
    const { ids, tables } = await applied({ ARCTIC_FEATURES: "sidecar,agent-assist,brand-moment", ARCTIC_DEPLOYMENT: "managed" });
    expect(ids).toEqual(["core", "sidecar", "brand-moment", "agent-assist"]);
    expect(tables).toEqual(
      expect.arrayContaining(["meetings", "sidecar_sessions", "sidecar_brand_moments", "sidecar_agent_assist_sessions"]),
    );
  });

  it("loads no private schema on a selfhost box with no list, even an explicitly selfhost one", () => {
    for (const env of [{}, { ARCTIC_DEPLOYMENT: "selfhost" }, { ARCTIC_FEATURES: "" }]) {
      expect(readEnabledFeatureSchemas(env)).toEqual([]);
      expect(loadSchemaDocuments(env).map((d: { id: string }) => d.id)).toEqual(["core"]);
    }
  });
});

describe("ARCTIC_FEATURES — one fail-closed list", () => {
  it("is off when missing", () => {
    expect(enabledIds({})).toEqual([]);
  });

  it("enables exactly what it lists, in any case and separator", () => {
    expect(enabledIds({ ARCTIC_FEATURES: "sidecar,agent-assist,brand-moment" })).toEqual([
      "sidecar",
      "brand-moment",
      "agent-assist",
    ]);
    expect(enabledIds({ ARCTIC_FEATURES: " Sidecar  agent-assist " })).toEqual(["sidecar", "agent-assist"]);
  });

  it("ignores unknown tokens and says so, by name", () => {
    const env = { ARCTIC_FEATURES: "sidecar,sidecr,1" };
    expect(enabledIds(env)).toEqual(["sidecar"]);
    expect(featureConfigWarnings(env)).toEqual([
      'ARCTIC_FEATURES names unknown feature "sidecr": ignored',
      'ARCTIC_FEATURES names unknown feature "1": ignored',
    ]);
  });

  it("keeps a capability off while the feature it requires is off", () => {
    expect(enabledIds({ ARCTIC_FEATURES: "agent-assist,brand-moment" })).toEqual([]);
  });

  it("still honours each legacy flag as an alias that adds its feature, and warns", () => {
    const env = { ARCTIC_FEATURES: "sidecar", ARCTIC_AGENT_ASSIST_ENABLED: "1" };
    expect(enabledIds(env)).toEqual(["sidecar", "agent-assist"]);
    expect(featureConfigWarnings(env)).toEqual([
      'ARCTIC_AGENT_ASSIST_ENABLED is retired: list "agent-assist" in ARCTIC_FEATURES instead (still honoured for now)',
    ]);
    // A legacy flag set to anything but 1/true adds nothing.
    expect(enabledIds({ ARCTIC_SIDECAR_ENABLED: "yes" })).toEqual([]);
  });

  it("turns brand moment on for a managed deployment that runs Sidecar, and only then", () => {
    expect(enabledIds({ ARCTIC_DEPLOYMENT: "managed", ARCTIC_FEATURES: "sidecar" })).toEqual([
      "sidecar",
      "brand-moment",
    ]);
    expect(enabledIds({ ARCTIC_DEPLOYMENT: "managed" })).toEqual([]);
    expect(enabledIds({ ARCTIC_DEPLOYMENT: "selfhost", ARCTIC_FEATURES: "sidecar" })).toEqual(["sidecar"]);
  });

  it("keeps production's three features on — legacy flags at 1, managed by console origin", () => {
    const production = {
      ARCTIC_SIDECAR_ENABLED: "1",
      ARCTIC_BRAND_MOMENT_ENABLED: "1",
      ARCTIC_AGENT_ASSIST_ENABLED: "1",
      CODEFOX_AUTH_ORIGIN: "https://admin.example.com",
    };
    expect(enabledIds(production)).toEqual(["sidecar", "brand-moment", "agent-assist"]);
    // And the one line that replaces those three says the same thing.
    expect(enabledIds({ ARCTIC_FEATURES: "sidecar,agent-assist,brand-moment" })).toEqual(
      enabledIds(production),
    );
  });

  it("agent-assist-jev: listed only, no legacy flag, off with Agent Assist off, never a managed default", () => {
    const jev = (env: Env) => isFeatureEnabled("agent-assist-jev", env);
    expect(jev({ ARCTIC_FEATURES: "sidecar,agent-assist,agent-assist-jev" })).toBe(true);
    expect(jev({ ARCTIC_FEATURES: "agent-assist-jev", ARCTIC_SIDECAR_ENABLED: "1", ARCTIC_AGENT_ASSIST_ENABLED: "1" })).toBe(true);
    expect(jev({ ARCTIC_FEATURES: "sidecar,agent-assist" })).toBe(false);
    expect(jev({ ARCTIC_FEATURES: "sidecar,agent-assist-jev" })).toBe(false);
    expect(jev({ ARCTIC_DEPLOYMENT: "managed", ARCTIC_FEATURES: "sidecar,agent-assist" })).toBe(false);
    // Production's env today does not turn it on.
    expect(
      jev({ ARCTIC_SIDECAR_ENABLED: "1", ARCTIC_AGENT_ASSIST_ENABLED: "1", CODEFOX_AUTH_ORIGIN: "https://admin.example.com" }),
    ).toBe(false);
    // No legacy flag means no retired-flag warning, and it is a known token.
    expect(featureConfigWarnings({ ARCTIC_FEATURES: "sidecar,agent-assist,agent-assist-jev" })).toEqual([]);
  });

  it("migrate.mjs and the app agree on every schema, case by case", () => {
    const cases: Env[] = [
      {},
      { ARCTIC_FEATURES: "sidecar" },
      { ARCTIC_FEATURES: "brand-moment" },
      { ARCTIC_FEATURES: "sidecar,agent-assist,brand-moment" },
      { ARCTIC_FEATURES: "sidecar,agent-assist,agent-assist-jev" },
      { ARCTIC_FEATURES: "bogus" },
      { ARCTIC_SIDECAR_ENABLED: "1" },
      { ARCTIC_SIDECAR_ENABLED: "true", ARCTIC_BRAND_MOMENT_ENABLED: "1" },
      { ARCTIC_AGENT_ASSIST_ENABLED: "1" },
      { ARCTIC_DEPLOYMENT: "managed", ARCTIC_SIDECAR_ENABLED: "1" },
      { CODEFOX_AUTH_ORIGIN: "https://admin.example", ARCTIC_FEATURES: "sidecar" },
      { CODEFOX_AUTH_ORIGIN: "https://admin.example", ARCTIC_DEPLOYMENT: "selfhost", ARCTIC_FEATURES: "sidecar" },
    ];
    for (const env of cases) {
      const app = readEnabledFeatureSchemas(env).map((d) => d.id);
      const migrate = loadSchemaDocuments(env)
        .map((d: { id: string }) => d.id)
        .filter((id: string) => id !== "core");
      expect(migrate, JSON.stringify(env)).toEqual(app);
    }
  });
});
