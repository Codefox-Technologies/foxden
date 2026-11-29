import { pathToFileURL } from "node:url";
import { setInboxAccessByEmail } from "@/lib/auth/service";
import { config } from "@/lib/config";
import { createDatabase } from "@/lib/db/client";

// The grant itself now lives in `lib/auth/service.ts`, beside the rest of staff management, so the Settings route
// and the MCP tool can call it with the ids they already hold instead of mapping them back to these words.

async function main(): Promise<void> {
  const [action = "", email = "", inboxSlug = "", ...extra] = process.argv.slice(2);
  if (extra.length > 0) throw new Error("Usage: npm run inbox-access -- <grant|revoke> <member-email> <inbox-slug>");
  const connection = createDatabase(config().DATABASE_URL);
  try {
    const result = await setInboxAccessByEmail(connection.db, { action, email, inboxSlug });
    console.log(`Inbox access ${result}: ${email.trim().toLowerCase()} -> ${inboxSlug.trim()}`);
  } finally {
    await connection.close();
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) await main();
