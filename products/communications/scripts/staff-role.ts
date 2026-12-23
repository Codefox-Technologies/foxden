import { pathToFileURL } from "node:url";
import { setUserRoleByEmail } from "@/lib/auth/service";
import { config } from "@/lib/config";
import { createDatabase } from "@/lib/db/client";

async function main(): Promise<void> {
  const [email = "", role = "", ...extra] = process.argv.slice(2);
  if (extra.length > 0) throw new Error("Usage: npm run staff-role -- <email> <admin|member>");
  const connection = createDatabase(config().DATABASE_URL);
  try {
    const updated = await setUserRoleByEmail(connection.db, { email, role });
    console.log(`Staff role set: ${updated.email} -> ${updated.role}`);
    // A demoted administrator who never held a grant can now see nothing, and the only way to know is to be
    // told — the service answers with the inboxes the account reaches after the change for exactly this.
    if (updated.role === "member" && updated.inboxIds.length === 0) {
      console.log(`${updated.name} is now a member with no inbox access. Grant one with: npm run inbox-access -- grant ${updated.email} <inbox-slug>`);
    }
  } finally {
    await connection.close();
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) await main();
