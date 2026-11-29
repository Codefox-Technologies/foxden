import postgres from "postgres";
import { truncateAll } from "@codefox/shared/testing/truncate.ts";
import { migrate } from "@/scripts/migrate";

export const EVALUATION_DATABASE_URL = process.env.COMMUNICATIONS_TEST_DATABASE_URL
  ?? "postgres://communications_test:communications_test@127.0.0.1:54426/communications_test";

/**
 * This truncates every table, so it refuses anything that is not provably the disposable test
 * database: loopback only, the compose file's port, and a name that starts `communications_test`.
 *
 * The name is a prefix rather than an exact match, matching `tests/helpers/database.ts`. Two
 * people — or two agents — working on the product at once each need their own database
 * (`communications_test_slack`, `communications_test_wa`) or they truncate each other's rows
 * mid-run. When the sibling guard was relaxed and this one was not, every assistance-evaluation
 * test refused before product code ran, which read as twelve failures in a suite where nothing
 * was actually broken.
 *
 * Every safety property is unchanged: a name that cannot belong to a real deployment, on a host
 * that cannot be one.
 */
export function assertEvaluationDatabase(url: string): void {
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

/**
 * What the reset leaves alone: the migration ledger, and every table the hand-kept list never named
 * (the channel and OAuth tables, which the evaluation never writes). A table a later migration adds is
 * emptied unless it is named here.
 */
const KEEP = [
  "schema_migrations", "message_attachments", "slack_user_links",
  "oauth_auth_codes", "oauth_clients",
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
