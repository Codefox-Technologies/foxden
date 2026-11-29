import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { AI_PROVIDER_IDS, aiProviderOffers } from "@codefox/shared/ai/providers.ts";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "@/scripts/migrate";
import { prepareTestDatabase, TEST_DATABASE_URL, TEST_OWNER_DATABASE_URL } from "./helpers/database";

const committedMigrations = path.resolve(import.meta.dirname, "../lib/db/migrations");

describe("migration history integrity", () => {
  let temporaryMigrations: string;

  beforeAll(async () => {
    await prepareTestDatabase();
    temporaryMigrations = await mkdtemp(path.join(tmpdir(), "communications-migrations-"));
    const files = (await readdir(committedMigrations)).filter((name) => name.endsWith(".sql"));
    await Promise.all(files.map(async (name) => {
      const body = await readFile(path.join(committedMigrations, name));
      await writeFile(path.join(temporaryMigrations, name), body);
    }));
  });

  afterAll(async () => {
    if (temporaryMigrations) await rm(temporaryMigrations, { recursive: true, force: true });
  });

  it("accepts unchanged history and rejects changed or removed applied files", async () => {
    const firstMigration = path.join(temporaryMigrations, "0001_identity.sql");
    const original = await readFile(firstMigration, "utf8");

    await expect(migrate(TEST_OWNER_DATABASE_URL, temporaryMigrations)).resolves.toBe(0);

    await writeFile(firstMigration, `${original}\n-- changed in temporary regression fixture\n`);
    await expect(migrate(TEST_OWNER_DATABASE_URL, temporaryMigrations)).rejects.toThrow(/checksum mismatch/);

    await writeFile(firstMigration, original);
    await unlink(firstMigration);
    await expect(migrate(TEST_OWNER_DATABASE_URL, temporaryMigrations)).rejects.toThrow(/missing.*0001_identity\.sql/i);
  });

  it("applies 0006 auto mode: policy fields, ownership, agent runs, evaluations", async () => {
    const client = postgres(TEST_DATABASE_URL, { max: 1 });
    try {
      const policyColumns = await client`select column_name from information_schema.columns where table_name = 'ai_policies' order by column_name`;
      expect(policyColumns.map((c) => c.column_name)).toEqual(expect.arrayContaining(["agent_name", "handoff_message", "auto_daily_limit", "auto_conversation_guard"]));
      const handled = await client`select column_default from information_schema.columns where table_name = 'conversations' and column_name = 'handled_by'`;
      expect(handled[0]!.column_default).toBe("'people'::text");
      const origin = await client`select is_nullable from information_schema.columns where table_name = 'ai_runs' and column_name = 'actor_user_id'`;
      expect(origin[0]!.is_nullable).toBe("YES");
      const evaluations = await client`select column_name from information_schema.columns where table_name = 'ai_evaluations' order by column_name`;
      expect(evaluations.map((c) => c.column_name)).toEqual(["cases", "corpus_version", "id", "mode", "model", "passed", "provider", "provider_calls", "ran_at", "report_path"]);
      await client`insert into inboxes (id, name, slug) values ('00000000-0000-4000-8000-000000000001', 'General', 'general') on conflict (id) do nothing`;
      await client`delete from ai_policies`;
      await expect(client`insert into ai_policies (inbox_id, mode) values ('00000000-0000-4000-8000-000000000001', 'auto')`).resolves.toBeDefined();
      await client`delete from ai_policies`;
    } finally {
      await client.end();
    }
  });

  it("applies 0008: the instance reservation counter can reach an operator-set cap up to 10000", async () => {
    const client = postgres(TEST_DATABASE_URL, { max: 1 });
    try {
      const check = await client`select pg_get_constraintdef(oid) as definition from pg_constraint where conname = 'ai_daily_budgets_reserved_check'`;
      expect(check[0]!.definition).toContain("10000");
      await client`delete from ai_daily_budgets where scope = 'migration-test'`;
      await expect(client`insert into ai_daily_budgets (scope, day, reserved) values ('migration-test', current_date, 10000)`).resolves.toBeDefined();
      await expect(client`insert into ai_daily_budgets (scope, day, reserved) values ('migration-test-over', current_date, 10001)`).rejects.toThrow(/ai_daily_budgets_reserved_check/);
      await client`delete from ai_daily_budgets where scope like 'migration-test%'`;
    } finally {
      await client.end();
    }
  });

  it("applies 0009 embed: settings table with its defaults and the visitor last-seen column", async () => {
    const client = postgres(TEST_DATABASE_URL, { max: 1 });
    try {
      const columns = await client`select column_name from information_schema.columns where table_name = 'embed_settings' order by column_name`;
      expect(columns.map((c) => c.column_name)).toEqual(["accent", "allowed_origins", "copy", "email_field", "greeting", "inbox_id", "intro_body", "intro_heading", "launcher_position", "mark_image", "resolved_line", "revision", "start_label", "title", "updated_at", "waiting_line", "working_line"]);
      const seen = await client`select is_nullable from information_schema.columns where table_name = 'visitor_sessions' and column_name = 'last_seen_at'`;
      expect(seen[0]!.is_nullable).toBe("YES");
      await client`insert into inboxes (id, name, slug) values ('00000000-0000-4000-8000-000000000001', 'General', 'general') on conflict (id) do nothing`;
      await client`delete from embed_settings`;
      await client`insert into embed_settings (inbox_id) values ('00000000-0000-4000-8000-000000000001')`;
      const row = await client`select greeting, email_field, launcher_position, allowed_origins, copy from embed_settings`;
      expect(row[0]).toMatchObject({ greeting: "Let’s talk.", email_field: "optional", launcher_position: "right", allowed_origins: [], copy: {} });
      await expect(client`update embed_settings set accent = 'purple'`).rejects.toThrow(/check/);
      await client`delete from embed_settings`;
    } finally {
      await client.end();
    }
  });

  it("applies 0016: an evaluation served through the manager gateway records with the model that served it", async () => {
    const client = postgres(TEST_DATABASE_URL, { max: 1 });
    try {
      const model = await client`select is_nullable from information_schema.columns where table_name = 'ai_evaluations' and column_name = 'model'`;
      expect(model[0]!.is_nullable).toBe("YES");
      await client`delete from ai_evaluations`;
      await expect(client`insert into ai_evaluations (id, mode, provider, cases, passed, provider_calls, corpus_version, model) values (gen_random_uuid(), 'live', 'admin', 17, 17, 13, 2, 'claude-opus-5')`).resolves.toBeDefined();
      await expect(client`insert into ai_evaluations (id, mode, provider, cases, passed, provider_calls, corpus_version) values (gen_random_uuid(), 'live', 'anthropic', 17, 17, 13, 2)`).resolves.toBeDefined();
      await expect(client`insert into ai_evaluations (id, mode, provider, cases, passed, provider_calls, corpus_version) values (gen_random_uuid(), 'live', 'none', 17, 17, 13, 2)`).rejects.toThrow(/ai_evaluations_provider_check/);
      await expect(client`insert into ai_evaluations (id, mode, provider, cases, passed, provider_calls, corpus_version, model) values (gen_random_uuid(), 'live', 'admin', 17, 17, 13, 2, '')`).rejects.toThrow(/ai_evaluations_model_check/);
      await client`delete from ai_evaluations`;
    } finally {
      await client.end();
    }
  });

  it("applies 0019: no staff daily run limit, and usage names the manager gateway", async () => {
    const client = postgres(TEST_DATABASE_URL, { max: 1 });
    try {
      const policyColumns = await client`select column_name from information_schema.columns where table_name = 'ai_policies'`;
      expect(policyColumns.map((c) => c.column_name)).not.toContain("daily_limit");
      expect(policyColumns.map((c) => c.column_name)).toContain("auto_daily_limit");
      const check = await client`select pg_get_constraintdef(oid) as definition from pg_constraint where conname = 'ai_usage_provider_check'`;
      expect(check[0]!.definition).toContain("'admin'");
      expect(check[0]!.definition).toContain("'anthropic'");
    } finally {
      await client.end();
    }
  });

  it("applies 0029: every standalone provider the suite names may record an evaluation and a usage row", async () => {
    const client = postgres(TEST_DATABASE_URL, { max: 1 });
    try {
      for (const name of ["ai_evaluations_provider_check", "ai_usage_provider_check"]) {
        const [row] = await client`select pg_get_constraintdef(oid) as definition from pg_constraint where conname = ${name}`;
        // Every provider that can answer a chat: the embeddings-only rows (Voyage, Cohere, Mistral) never serve Culpeo.
        for (const id of AI_PROVIDER_IDS.filter((p) => aiProviderOffers(p, "chat"))) expect(row!.definition, `${name} lacks ${id}`).toContain(`'${id}'`);
      }
    } finally {
      await client.end();
    }
  });
});
