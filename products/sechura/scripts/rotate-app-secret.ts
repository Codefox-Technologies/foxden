import { withCommandTx } from "@/lib/db/tx";
import { pgClient } from "@/lib/db/client";
import { rotateAppSecret } from "@/lib/ops/secrets/rotate";

/**
 * Re-seals every stored secret from OLD_APP_SECRET to APP_SECRET (lib/ops/secrets/rotate.ts).
 * Stop the app and the worker first; start them with the new APP_SECRET after. Prints counts only.
 *   OLD_APP_SECRET=<current> APP_SECRET=<new> npm run rotate-app-secret
 */
async function main() {
  const oldSecret = process.env.OLD_APP_SECRET ?? "";
  const newSecret = process.env.APP_SECRET ?? "";
  const lines = await withCommandTx((tx) => rotateAppSecret(tx, oldSecret, newSecret));
  for (const l of lines) console.log(`${l.table}.${l.column}: ${l.skipped ?? `${l.resealed} re-sealed, ${l.alreadyNew} already on the new secret`}`);
}

main().then(() => pgClient().end(), (e: unknown) => {
  console.error(`refused: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
