import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { config } from "@/lib/config";
import { createDatabase, type Database } from "@/lib/db/client";

const DEMO = {
  inboxes: [
    ["00000000-0000-4000-8000-000000000011", "Demonstration information", "demo-information"],
    ["00000000-0000-4000-8000-000000000012", "Demonstration onboarding", "demo-onboarding"],
    ["00000000-0000-4000-8000-000000000013", "Demonstration support", "demo-support"],
  ],
  conversations: [
    {
      suffix: "21",
      inbox: "11",
      name: "Demo information visitor",
      subject: "Demonstration information request",
      body: "This is synthetic demonstration data asking where to find product information.",
    },
    {
      suffix: "22",
      inbox: "12",
      name: "Demo onboarding visitor",
      subject: "Demonstration onboarding question",
      body: "This is synthetic demonstration data asking what happens during onboarding.",
    },
    {
      suffix: "23",
      inbox: "13",
      name: "Demo support visitor",
      subject: "Demonstration support request",
      body: "This is synthetic demonstration data asking for help with a sample account.",
    },
  ],
} as const;

const id = (suffix: string) => `00000000-0000-4000-8000-0000000000${suffix}`;

export async function seedDemonstrationData(
  db: Database,
  optedIn: boolean,
): Promise<{ inboxes: number; conversations: number; messages: number }> {
  if (!optedIn) throw new Error("Set COMMUNICATIONS_DEMO_SEED=true to load synthetic demonstration data.");

  return db.transaction(async (transaction) => {
    for (const [inboxId, name, slug] of DEMO.inboxes) {
      await transaction.execute(sql`
        insert into inboxes (id, name, slug) values (${inboxId}::uuid, ${name}, ${slug})
        on conflict (id) do nothing
      `);
    }
    for (const fixture of DEMO.conversations) {
      const contactId = id(`3${fixture.suffix.slice(1)}`);
      const identityId = id(`4${fixture.suffix.slice(1)}`);
      const sessionId = id(`5${fixture.suffix.slice(1)}`);
      const conversationId = id(`6${fixture.suffix.slice(1)}`);
      const messageId = id(`7${fixture.suffix.slice(1)}`);
      const requestId = id(`8${fixture.suffix.slice(1)}`);
      const inboxId = id(fixture.inbox);
      await transaction.execute(sql`
        insert into contacts (id, name, email, email_verified)
        values (${contactId}::uuid, ${fixture.name}, null, false)
        on conflict (id) do nothing
      `);
      await transaction.execute(sql`
        insert into channel_identities (id, inbox_id, contact_id, channel, external_id)
        values (${identityId}::uuid, ${inboxId}::uuid, ${contactId}::uuid, 'web', ${`demo-${fixture.suffix}`})
        on conflict (id) do nothing
      `);
      await transaction.execute(sql`
        insert into conversations (id, inbox_id, contact_id, subject, preview, status, waiting_since)
        values (${conversationId}::uuid, ${inboxId}::uuid, ${contactId}::uuid, ${fixture.subject}, ${fixture.body}, 'open', now())
        on conflict (id) do nothing
      `);
      await transaction.execute(sql`
        insert into visitor_sessions (id, inbox_id, channel_identity_id, conversation_id, token_digest, expires_at)
        values (${sessionId}::uuid, ${inboxId}::uuid, ${identityId}::uuid, ${conversationId}::uuid,
          ${fixture.suffix.repeat(32)}, now() + interval '30 days')
        on conflict (id) do nothing
      `);
      await transaction.execute(sql`
        insert into messages (id, conversation_id, kind, body, author_name, visitor_session_id, request_id)
        values (${messageId}::uuid, ${conversationId}::uuid, 'incoming', ${fixture.body}, ${fixture.name}, ${sessionId}::uuid, ${requestId}::uuid)
        on conflict (id) do nothing
      `);
    }
    const inboxRows = await transaction.execute(sql`select count(*)::int as count from inboxes where id in (${sql.join(DEMO.inboxes.map(([value]) => sql`${value}::uuid`), sql`, `)})`);
    const conversationIds = DEMO.conversations.map((fixture) => id(`6${fixture.suffix.slice(1)}`));
    const conversationRows = await transaction.execute(sql`select count(*)::int as count from conversations where id in (${sql.join(conversationIds.map((value) => sql`${value}::uuid`), sql`, `)})`);
    const messageRows = await transaction.execute(sql`select count(*)::int as count from messages where conversation_id in (${sql.join(conversationIds.map((value) => sql`${value}::uuid`), sql`, `)})`);
    return {
      inboxes: Number(inboxRows[0]!.count),
      conversations: Number(conversationRows[0]!.count),
      messages: Number(messageRows[0]!.count),
    };
  });
}

async function main(): Promise<void> {
  const connection = createDatabase(config().DATABASE_URL);
  try {
    const result = await seedDemonstrationData(connection.db, process.env.COMMUNICATIONS_DEMO_SEED === "true");
    console.log(`Synthetic demonstration data ready: ${result.inboxes} inboxes, ${result.conversations} conversations, ${result.messages} messages.`);
  } finally {
    await connection.close();
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) await main();
