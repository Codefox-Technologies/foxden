/**
 * Mint a `csk_` API key for /api/v1, attributed to `--owner` (an email) or,
 * without it, the first admin user.
 *
 *   DATABASE_URL=... APP_SECRET=... BASE_URL=http://localhost:3000 \
 *   ORG_NAME=Corsac EMAIL_BACKEND=none npx tsx scripts/create-api-key.ts --label "zapier" [--owner ops@example.com]
 *
 * A key sees only the documents and templates its creator owns, so a key for
 * an integration that reads templates must be minted as their owner; the
 * script prints how many templates the key will see. An integration that
 * draws from the organisation's shared templates holds an agent's key
 * instead (0033), which an admin mints on Settings → People, so this script
 * refuses an agent.
 *
 * The key is printed ONCE — only its sha256 digest is stored.
 */
import { and, asc, count, eq, sql as q } from "drizzle-orm";
import { createApiKey } from "@/lib/api/keys";
import { db, sql } from "@/lib/db/client";
import { documents, users } from "@/lib/db/schema";

async function main() {
  const arg = (name: string) => {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const label = arg("--label");
  const ownerEmail = arg("--owner");
  if (!label) {
    console.error('Usage: npx tsx scripts/create-api-key.ts --label "<label>" [--owner <email>]');
    process.exit(1);
  }

  const [owner] = ownerEmail
    ? await db.select().from(users).where(q`lower(${users.email}) = ${ownerEmail.trim().toLowerCase()}`).limit(1)
    : await db
        .select()
        .from(users)
        .where(eq(users.role, "admin"))
        .orderBy(asc(users.createdAt))
        .limit(1);
  if (owner?.kind === "agent") {
    console.error("That is an agent: a manager mints its keys on Settings → People, where the mint is recorded.");
    process.exit(1);
  }
  if (!owner) {
    console.error(
      ownerEmail
        ? `No user with the email ${ownerEmail}.`
        : "No user who can manage Corsac exists: bootstrap the instance first.",
    );
    process.exit(1);
  }

  const [{ templates }] = await db
    .select({ templates: count() })
    .from(documents)
    .where(and(eq(documents.ownerId, owner.id), eq(documents.kind, "template")));

  const { id, key } = await createApiKey(db, { label, createdBy: owner.id });
  console.log(`Created API key ${id} (label: ${label}, created by ${owner.email})`);
  console.log(`It sees the ${templates} template(s) ${owner.email} owns, and nothing else.`);
  console.log(`\n  ${key}\n`);
  console.log("Store this now: it is shown once and cannot be recovered.");
}

main()
  .then(async () => {
    await sql.end({ timeout: 5 });
  })
  .catch(async (e) => {
    console.error(e);
    await sql.end({ timeout: 5 });
    process.exit(1);
  });
