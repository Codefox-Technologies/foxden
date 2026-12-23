import postgres from "postgres";
import { truncateAll } from "@codefox/shared/testing/truncate.ts";
import { pgClient } from "@/lib/db/client";
import { DEFAULT_RULE, DEFAULT_RULE_VERSION_ID } from "@/lib/outbound/rules/default";

/**
 * Empty every table between integration tests, keeping the migration ledger and the one settings row, reset to its
 * defaults. The runtime login `growth_app` may not TRUNCATE, so its reset goes through the owner's connection
 * (`GROWTH_TEST_OWNER_DATABASE_URL`).
 */
const ownerUrl = process.env.GROWTH_TEST_OWNER_DATABASE_URL;
let owner: ReturnType<typeof postgres> | null = null;

export async function resetDb(): Promise<void> {
  const sql = ownerUrl ? (owner ??= postgres(ownerUrl, { max: 1, onnotice: () => {} })) : pgClient();
  await truncateAll(sql, {
    keep: ["schema_migrations", "instance_settings"],
    allowRemote: process.env.CI === "true",
    after: async (tx) => {
      // The settings row as a fresh install has it. The columns are read from the catalogue, so a setting added later is
      // reset too: listed by hand, a test's setting leaked into the next file on this worker's database copy.
      const columns = (await tx.unsafe(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'instance_settings' AND column_name <> 'id'",
      )) as Array<{ column_name: string }>;
      await tx.unsafe(`UPDATE instance_settings SET ${columns.map((c) => `"${c.column_name}" = DEFAULT`).join(", ")}`);
      // The starter topic migration 0006 seeds, as a fresh install has it.
      await tx.unsafe("INSERT INTO topics (id, name, description) VALUES ('top_newsletter', 'Newsletter', 'News from us, now and then.')");
      // As migration 0370 makes it.
      await tx.unsafe("INSERT INTO mail_services (id, kind, name, use, state) VALUES ('msv_suite', 'suite', 'Foxden''s mail service', 'main', 'ready')");
      // As migration 0700 makes it.
      await tx.unsafe("INSERT INTO company_languages (code, is_default) VALUES ('en', true)");
      // As migration 0704 makes them.
      await tx.unsafe("INSERT INTO footer_words (language, why, unsubscribe_label) VALUES ('en', 'You are getting this email because you signed up for news from us.', 'Unsubscribe')");
      // `*` version 1, as migration 0321 makes it.
      await tx.unsafe("INSERT INTO outreach_rule_versions (id, region, version, rule, changed_via) VALUES ($1, '*', 1, $2::jsonb, 'migration')", [DEFAULT_RULE_VERSION_ID, JSON.stringify(DEFAULT_RULE)]);
      await tx.unsafe("INSERT INTO outreach_rules (region, current_version) VALUES ('*', 1)");
    },
  });
}

/**
 * ANALYZE the database as its owner (the runtime login may not), for a test that loads thousands of rows and queries
 * them at once. After a reset the planner takes each table for one row, and a segment's query then runs for many
 * minutes on 10,000 contacts.
 */
export async function analyzeDb(): Promise<void> {
  const sql = ownerUrl ? (owner ??= postgres(ownerUrl, { max: 1, onnotice: () => {} })) : pgClient();
  await sql.unsafe("ANALYZE");
}

/** The owner's connection (the runtime login may not create a function or a trigger a test stands a race in with). */
export function ownerSql(): ReturnType<typeof postgres> {
  return ownerUrl ? (owner ??= postgres(ownerUrl, { max: 1, onnotice: () => {} })) : (pgClient() as unknown as ReturnType<typeof postgres>);
}

export async function closeOwner(): Promise<void> {
  await owner?.end();
  owner = null;
}
