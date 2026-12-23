/**
 * DATABASE_URL=... APP_SECRET=... BASE_URL=https://sign.example.com \
 * ORG_NAME=Example EMAIL_BACKEND=none npx tsx scripts/promote-user.ts --email person@example.com --role admin
 * For granting the first additional admin, which the UI cannot do. It goes through `setUserRole`, so the
 * last-admin guard applies: never edit the role in the database by hand.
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
