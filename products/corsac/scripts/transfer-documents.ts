/**
 * Hands named documents to an agent, before an integration's key is swapped for the agent's.
 * docker compose -f compose.prod.yaml run --rm --no-deps -T app \
 *   npx tsx scripts/transfer-documents.ts --to <agent address or usr_ id> \
 *   --by <your admin address> doc_a doc_b [--apply]
 * Without --apply it prints what would move and changes nothing. Templates are never moved. The rules are in
 * lib/documents/transfer.ts.
 */
import { db, sql } from "@/lib/db/client";
import { TransferRefused, transferDocumentsToAgent } from "@/lib/documents/transfer";

const USAGE =
  "Usage: npx tsx scripts/transfer-documents.ts --to <agent> --by <admin> <doc_id>... [--apply]";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const to = arg("to");
  const by = arg("by");
  const documentIds = process.argv.slice(2).filter((a) => a.startsWith("doc_"));
  const apply = process.argv.includes("--apply");
  if (!to || !by || documentIds.length === 0) {
    console.error(USAGE);
    process.exit(1);
  }
  try {
    const { agentId, lines } = await transferDocumentsToAgent(db, { to, by, documentIds, apply });
    console.log(apply ? `Handed to ${agentId}:` : `DRY RUN, pass --apply to make it. For ${agentId}:`);
    for (const l of lines) {
      console.log(`  ${l.id}  ${l.outcome.padEnd(14)}  ${l.status ?? "-"}  from ${l.fromUserId ?? "-"}  ${l.title ?? ""}`);
    }
  } catch (e) {
    if (e instanceof TransferRefused) {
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
