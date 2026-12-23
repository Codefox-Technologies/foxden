/**
 * Usage: npm run provision-workspace -- "<workspace name>" <admin email> ["<admin name>"] [<timezone>]
 * Creates the install's workspace, its System principal and the first admin.
 */
import { withCommandTx } from "@/lib/db/tx";
import { provisionWorkspace } from "@/lib/principals/commands";
import { pgClient } from "@/lib/db/client";

// tsx runs this as CommonJS (the package has no "type": "module"), so no top-level await.
async function main() {
  const [name, email, adminName, timezone] = process.argv.slice(2);
  if (!name || !email) {
    console.error('Usage: npm run provision-workspace -- "<workspace name>" <admin email> ["<admin name>"] [<timezone>]');
    process.exit(1);
  }
  const out = await withCommandTx((tx) => provisionWorkspace(tx, { name, timezone, admin: { email, name: adminName ?? email } }));
  console.log(JSON.stringify(out));
  await pgClient().end();
}

main().catch((e) => { console.error(e); process.exit(1); });
