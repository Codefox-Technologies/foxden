/**
 * Change an existing user's role by email.
 *
 *   DATABASE_URL=... APP_SECRET=... BASE_URL=https://sign.codefox.ai \
 *   ORG_NAME=Codefox EMAIL_BACKEND=none \
 *   npx tsx scripts/promote-user.ts --email ty@codefox.ai --role admin
 *
 * This is the reviewed, committed path for the one case the UI cannot serve:
 * granting the *first* additional admin on an instance whose only admin came
 * from `/setup`. Everything after that is Settings → Users. It exists because
 * `AGENTS.md` forbids hand-editing a database — the change still runs through
 * `setUserRole`, so the last-admin guard applies here exactly as it does in
 * the app, and the statement is code someone reviewed rather than a one-off
 * typed at a psql prompt.
 *
 * In production it runs inside the app image against the stack, the same way
 * the runbook's erasure script does — never against a database by hand.
 */
import { db, sql } from "@/lib/db/client";
import { LastAdminError } from "@codefox/shared/access";
import { isRole, setUserRoleByEmail, UserNotFoundError } from "@/lib/auth/roles";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const USAGE =
  "Usage: npx tsx scripts/promote-user.ts --email <address> --role <admin|member>";

async function main() {
  const email = arg("email");
  const role = arg("role");
  if (!email || !role) {
    console.error(USAGE);
    process.exit(1);
  }
  if (!isRole(role)) {
    console.error(`Unknown role "${role}".\n${USAGE}`);
    process.exit(1);
  }

  try {
    const user = await setUserRoleByEmail(db, email, role);
    console.log(`${user.email} is now ${user.role}.`);
  } catch (e) {
    if (e instanceof UserNotFoundError) {
      console.error(
        `${e.message}. They must sign in or accept an invitation once before a role can be set.`,
      );
      process.exit(1);
    }
    if (e instanceof LastAdminError) {
      console.error(e.message);
      process.exit(1);
    }
    throw e;
  }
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
