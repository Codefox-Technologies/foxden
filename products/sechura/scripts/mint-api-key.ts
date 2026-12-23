/**
 * Usage: npm run mint-api-key -- <email | agent key> ["<label>"] [--read]
 * Operator path (the System actor) for minting a `swk_` key before the app's
 * key settings exist. Prints the plaintext once; only its sha256 is stored.
 */
import { sql } from "drizzle-orm";
import { loadSystemPrincipal, systemActor } from "@/lib/access/actor";
import { mintApiKey } from "@/lib/auth/api-keys";
import { pgClient } from "@/lib/db/client";
import { one, withCommandTx } from "@/lib/db/tx";

// tsx runs this as CommonJS (the package has no "type": "module"), so no top-level await.
async function main() {
  const args = process.argv.slice(2);
  const read = args.includes("--read");
  const [who, label] = args.filter((a) => a !== "--read");
  if (!who) {
    console.error('Usage: npm run mint-api-key -- <email | agent key> ["<label>"] [--read]');
    process.exit(1);
  }
  const out = await withCommandTx(async (tx) => {
    const p = await one<{ id: string; workspace_id: string }>(tx, sql`
      SELECT id, workspace_id FROM principal WHERE (email = ${who.toLowerCase()} OR key = ${who}) AND kind <> 'client' AND deactivated_at IS NULL LIMIT 1`);
    if (!p) throw new Error(`No active person or agent "${who}".`);
    const system = systemActor(await loadSystemPrincipal(tx, p.workspace_id));
    return mintApiKey(tx, system, { label: label ?? "operator", scope: read ? "read" : "readwrite", principalId: p.id });
  });
  console.log(JSON.stringify(out));
  await pgClient().end();
}

main().catch((e) => { console.error(e); process.exit(1); });
