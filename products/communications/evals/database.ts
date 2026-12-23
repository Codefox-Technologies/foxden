import postgres from "postgres";
import { truncateAll } from "@codefox/shared/testing/truncate.ts";
import { migrate } from "@/scripts/migrate";

export const EVALUATION_DATABASE_URL = process.env.COMMUNICATIONS_TEST_DATABASE_URL
  ?? "postgres://communications_test:communications_test@127.0.0.1:54426/communications_test";

/**
 * This truncates every table, so it refuses anything that is not provably the disposable test database. The name is a
 * prefix, as in `tests/helpers/database.ts`, so two people working at once can each have their own.
 */
function assertEvaluationDatabase(url: string): void {
  const parsed = new URL(url);
  if (
    parsed.protocol !== "postgres:"
    || parsed.hostname !== "127.0.0.1"
    || parsed.port !== "54426"
    || !parsed.pathname.startsWith("/communications_test")
  ) {
    throw new Error("Assistance evaluation requires an owned communications_test* database on 127.0.0.1:54426.");
  }
}

/** As `tests/helpers/database.ts`'s: the owner, for the migrate and the TRUNCATE the runtime login may not run. */
const EVALUATION_OWNER_DATABASE_URL = process.env.COMMUNICATIONS_TEST_OWNER_DATABASE_URL ?? EVALUATION_DATABASE_URL;

const KEEP = [
  "schema_migrations", "message_attachments", "slack_user_links",
  "whatsapp_inbound", "whatsapp_deliveries", "whatsapp_connections",
  "slack_inbound", "slack_threads", "slack_deliveries", "slack_connections", "slack_pacing", "slack_inbox_settings",
];

export async function resetEvaluationDatabase(url = EVALUATION_OWNER_DATABASE_URL): Promise<void> {
  assertEvaluationDatabase(url);
  await migrate(url);
  const client = postgres(url, { max: 1 });
  try {
    await truncateAll(client, {
      keep: KEEP,
      after: async (tx) => {
        await tx.unsafe("insert into inboxes (id, name, slug) values ('00000000-0000-4000-8000-000000000001', 'General', 'general')");
      },
    });
  } finally {
    await client.end();
  }
}
