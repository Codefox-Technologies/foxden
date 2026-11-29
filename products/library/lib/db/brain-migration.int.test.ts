/**
 * Migration 0064 (the brain's groundwork, ruling D4) on a database as an install has it at 0060: every organisation
 * already there is left NULL (every part of the brain off), and one made after it starts true (on). No row is written.
 * Migration 0081 (H6's overview pages, a part added later): every organisation already there keeps the new part off.
 * Migration 0084 (H11's moments): the three CHECKs list exactly every part, `moments` last, once every file has run.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { randomId } from "@codefox/shared/ids/index.ts";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";

const name = `library_brain_mig_${randomId(8).toLowerCase().replace(/[^a-z0-9]/g, "x")}_test`;
const pageName = `${name.slice(0, -5)}_page_test`;
let client: ReturnType<typeof postgres>;
let pageClient: ReturnType<typeof postgres>;
afterAll(async () => {
  await client?.end();
  await pageClient?.end();
  await getDb().execute(sql.raw(`DROP DATABASE IF EXISTS ${name}`));
  await getDb().execute(sql.raw(`DROP DATABASE IF EXISTS ${pageName}`));
});

describe("migration 0064: the brain's switches", () => {
  it("switches nothing on for an organisation already there, and starts a new one on", async () => {
    await getDb().execute(sql.raw(`CREATE DATABASE ${name}`));
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${name}`;
    client = postgres(url.toString(), { max: 2, onnotice: () => {} });
    const dir = path.join(__dirname, "migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    for (const f of files.filter((f) => f < "0064")) await client.unsafe(readFileSync(path.join(dir, f), "utf8"));
    await client.unsafe(`INSERT INTO organisations (id, domain, name) VALUES ('org_before', 'before.test', 'Northwind')`);
    for (const f of files.filter((f) => f >= "0064")) await client.unsafe(readFileSync(path.join(dir, f), "utf8"));
    await client.unsafe(`INSERT INTO organisations (id, domain, name) VALUES ('org_after', 'after.test', 'Acme')`);

    const orgs = await client<{ id: string; brain_on_by_default: boolean | null }[]>`SELECT id, brain_on_by_default FROM organisations ORDER BY id`;
    expect(orgs).toEqual([
      { id: "org_after", brain_on_by_default: true },
      { id: "org_before", brain_on_by_default: null },
    ]);
    // No row written for either: the switches start from the column.
    expect(await client`SELECT 1 FROM brain_settings`).toHaveLength(0);
  });
});

describe("migration 0081: overview pages, a part added later", () => {
  it("keeps the new part off for every organisation already here, and leaves a new one with every part on", async () => {
    await getDb().execute(sql.raw(`CREATE DATABASE ${pageName}`));
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${pageName}`;
    pageClient = postgres(url.toString(), { max: 2, onnotice: () => {} });
    const dir = path.join(__dirname, "migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    for (const f of files.filter((f) => f < "0064")) await pageClient.unsafe(readFileSync(path.join(dir, f), "utf8"));
    await pageClient.unsafe(`INSERT INTO organisations (id, domain, name) VALUES ('org_old', 'old.test', 'Before the brain')`);
    for (const f of files.filter((f) => f >= "0064" && f < "0081")) await pageClient.unsafe(readFileSync(path.join(dir, f), "utf8"));
    // Made after 0064: every part with no row of its own is on there.
    await pageClient.unsafe(`INSERT INTO organisations (id, domain, name) VALUES ('org_mid', 'mid.test', 'After the brain')`);
    for (const f of files.filter((f) => f >= "0081")) await pageClient.unsafe(readFileSync(path.join(dir, f), "utf8"));
    await pageClient.unsafe(`INSERT INTO organisations (id, domain, name) VALUES ('org_new', 'new.test', 'Fresh')`);

    // Only the organisation that would have switched it on gets a row, off; no other part is touched.
    expect(await pageClient`SELECT organisation_id, capability, enabled FROM brain_settings ORDER BY organisation_id`).toEqual([{ organisation_id: "org_mid", capability: "page", enabled: false }]);
    // The widened CHECKs take the new parts: H6's page, and H11's moments (0084), which writes no row of its own.
    await pageClient.unsafe(`INSERT INTO brain_settings (organisation_id, capability, enabled) VALUES ('org_new', 'page', true)`);
    await pageClient.unsafe(`INSERT INTO brain_settings (organisation_id, capability, enabled) VALUES ('org_new', 'moments', true)`);
    await expect(pageClient.unsafe(`INSERT INTO brain_settings (organisation_id, capability, enabled) VALUES ('org_new', 'digest', true)`)).rejects.toThrow(/brain_settings_capability_check/);
    // After every migration, each of the three lists exactly 0064's four values, 0081's page and 0084's moments, and
    // the run log's, added NOT VALID by each, is validated by its own file: nothing is left unvalidated.
    const checks = await pageClient<{ conname: string; def: string; convalidated: boolean }[]>`
      SELECT conname, pg_get_constraintdef(oid) AS def, convalidated FROM pg_constraint WHERE conname LIKE 'brain\_%\_capability\_check' ORDER BY conname`;
    expect(checks.map((c) => c.conname)).toEqual(["brain_runs_capability_check", "brain_settings_capability_check", "brain_space_settings_capability_check"]);
    for (const c of checks) {
      expect(c.convalidated, c.conname).toBe(true);
      expect([...c.def.matchAll(/'([a-z]+)'::text/g)].map((m) => m[1]), c.conname).toEqual(["listen", "followup", "brief", "garden", "page", "moments"]);
    }
  });
});
