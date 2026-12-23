import { isRole } from "@codefox/shared/access";
import { config } from "@/lib/config";
import { createDatabase } from "@/lib/db/client";
import { provisionUser } from "@/lib/auth/service";
import { noPeopleYet, seedAutomaticDefaults } from "@/lib/ai/automatic";

const email = process.env.PROVISION_EMAIL;
const name = process.env.PROVISION_NAME;
const password = process.env.PROVISION_PASSWORD;
const role = process.env.PROVISION_ROLE;
if (!email || !name || !password || !isRole(role)) {
  throw new Error("PROVISION_EMAIL, PROVISION_NAME, PROVISION_PASSWORD and PROVISION_ROLE (manager or member) are required");
}
const connection = createDatabase(config().DATABASE_URL);
try {
  // The first person of a new installation: its inboxes start in drafts where Admin is connected (lib/ai/automatic.ts).
  const firstSetup = await noPeopleYet(connection.db);
  const user = await provisionUser(connection.db, { email, name, password, role });
  console.log(`User ready: ${user.id} (${user.email}, ${user.role})`);
  if (firstSetup && (await seedAutomaticDefaults(connection.db)).length) {
    console.log("AI drafts are on for this installation's inboxes: a person reads and sends every reply (each channel's page switches it off).");
  }
} finally {
  await connection.close();
}
