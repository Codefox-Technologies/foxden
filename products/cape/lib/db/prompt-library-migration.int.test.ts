import { copyFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropScratchDatabase } from "@/lib/test/scratch-db";

/**
 * 0078 on a database that already holds numbers with their own words: each non-blank message becomes a `carrier`
 * prompt in the tenant's library, linked to that number's slot — and nothing on `numbers` changes, so the old columns
 * still work as the fallback. A scratch database of this run's own, migrated to 0077, seeded, taken to the head.
 */
const MIGRATIONS = path.join(__dirname, "migrations");
const base = new URL(process.env.CAPE_TEST_OWNER_DATABASE_URL ?? process.env.DATABASE_URL!);
const scratchName = `${base.pathname.slice(1)}_prm0078`;
const scratchUrl = Object.assign(new URL(base), { pathname: `/${scratchName}` }).toString();
let admin: postgres.Sql;
let sql: postgres.Sql;

function migrationsUpTo(last: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "cape-0078-"));
  for (const f of readdirSync(MIGRATIONS).filter(f => f.endsWith(".sql") && f <= last)) copyFileSync(path.join(MIGRATIONS, f), path.join(dir, f));
  return dir;
}
const RUNNER = path.join(__dirname, "..", "..", "packages", "shared", "src", "db", "migrate.mjs");
async function migrate(dir: string) {
  const { runMigrations } = await import(/* @vite-ignore */ RUNNER) as { runMigrations: (sql: postgres.Sql, dir: string) => Promise<void> };
  await runMigrations(postgres(scratchUrl, { max: 1, onnotice: () => {} }), dir);
}

beforeAll(async () => {
  admin = postgres(base.toString(), { max: 1, onnotice: () => {} });
  await admin.unsafe(`DROP DATABASE IF EXISTS ${scratchName} WITH (FORCE)`);
  await admin.unsafe(`CREATE DATABASE ${scratchName}`);
  await migrate(migrationsUpTo("0077_power_outside_hours.sql"));
  sql = postgres(scratchUrl, { max: 1, onnotice: () => {} });
  await sql`INSERT INTO tenants (id, name) VALUES ('tnt_m', 'Codefox')`;
  await sql`INSERT INTO clients (id, tenant_id, name) VALUES ('cli_m', 'tnt_m', 'Codefox')`;
  await sql`INSERT INTO numbers (id, e164, tenant_id, client_id, label, closed_message, no_agents_message, timeout_message, menu_template, menu_settings)
    VALUES ('num_menu', '+27100000001', 'tnt_m', 'cli_m', 'Sales line', 'We are closed.', '   ', NULL, 'menu',
      ${sql.json({ prompt: "Press 1 for sales.", options: [{ digit: "1", target: { kind: "queue" } }] })}),
      ('num_open', '+27100000002', 'tnt_m', 'cli_m', 'Support', NULL, 'Nobody is free.', ${"x".repeat(450)}, 'open-closed', ${sql.json({ openMessage: "Welcome to support." })}),
      ('num_bare', '+27100000003', 'tnt_m', 'cli_m', 'Bare', NULL, NULL, NULL, 'straight-to-queue', ${sql.json({ prompt: "ignored: not a menu" })})`;
  await migrate(MIGRATIONS);
}, 90_000);
afterAll(async () => {
  await sql?.end();
  if (admin) await dropScratchDatabase(admin, scratchName);
}, 60_000);

describe("0078: existing words move into the prompt library", () => {
  it("one carrier prompt per non-blank message, linked to its number's slot", async () => {
    const links = await sql<{ number_id: string; slot: string; name: string; text: string; source: string; tenant_id: string }[]>`
      SELECT np.number_id, np.slot, p.name, p.text, p.source, p.tenant_id FROM number_prompts np JOIN prompts p ON p.id = np.prompt_id
      ORDER BY np.number_id, np.slot`;
    expect(links.map(l => [l.number_id, l.slot, l.name, l.text.length > 60 ? `${l.text.length} chars` : l.text])).toEqual([
      ["num_menu", "closed", "Sales line: closed", "We are closed."],
      ["num_menu", "menu", "Sales line: menu", "Press 1 for sales."],
      ["num_open", "no_agents", "Support: nobody available", "Nobody is free."],
      ["num_open", "timeout", "Support: long wait", "400 chars"],
      ["num_open", "welcome", "Support: welcome", "Welcome to support."],
    ]);
    expect(new Set(links.map(l => `${l.source}/${l.tenant_id}`))).toEqual(new Set(["carrier/tnt_m"]));
    expect(await sql`SELECT count(*)::int AS n FROM prompts`).toEqual([{ n: 5 }]);
  });

  it("leaves the numbers' own columns as they were (the fallback)", async () => {
    const [n] = await sql<{ closed_message: string; menu_settings: { prompt: string } }[]>`SELECT closed_message, menu_settings FROM numbers WHERE id = 'num_menu'`;
    expect([n.closed_message, n.menu_settings.prompt]).toEqual(["We are closed.", "Press 1 for sales."]);
  });

  it("refuses what the library must never hold", async () => {
    await expect(sql`INSERT INTO prompts (id, tenant_id, name, text, source) VALUES ('prm_bad0000000000000', 'tnt_m', 'x', '   ', 'carrier')`).rejects.toThrow(/prompts_text_bounded/);
    await expect(sql`INSERT INTO prompts (id, tenant_id, name, text, source) VALUES ('prm_bad0000000000001', 'tnt_m', 'x', 'words', 'ai')`).rejects.toThrow(/prompts_ai_has_voice/);
    await expect(sql`INSERT INTO number_prompts (number_id, slot, prompt_id) SELECT 'num_bare', 'greeting', id FROM prompts LIMIT 1`).rejects.toThrow(/number_prompts_slot_known/);
    await expect(sql`DELETE FROM prompts WHERE id IN (SELECT prompt_id FROM number_prompts)`).rejects.toThrow(/foreign key/);
    await expect(sql`INSERT INTO prompt_audio (id, tenant_id, kind, sha256, storage_key, content_type, bytes, duration_ms)
      VALUES ('pau_bad0000000000000', 'tnt_m', 'upload', ${"a".repeat(64)}, '../etc/passwd', 'audio/wav', 10, 1000)`).rejects.toThrow(/prompt_audio_storage_key_shape/);
  });
});
