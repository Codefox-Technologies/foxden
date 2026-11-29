/**
 * GDPR Art. 17 erasure for one signer.
 *
 *   docker compose -f compose.prod.yaml run --rm --no-deps -T app \
 *     npx tsx scripts/erase-recipient.ts --email '<address>' --confirm
 *
 * Without --confirm it prints the scope and changes nothing. The stack must
 * already be up: `run --no-deps app` mounts the data volume but does not start
 * the database.
 *
 * What is erased, what is retained, and why, is documented on
 * lib/gdpr/erase-recipient.ts — which is also where the behaviour is tested.
 * The short version: severable ceremony PII is overwritten with `[erased]`;
 * the audit chain, the fields, the anchors, the sealed artifacts and every
 * stored object are retained under Art. 17(3)(e), and documents.deleted_at is
 * never touched.
 */
import { db, sql } from "@/lib/db/client";
import { forgetSignature } from "@/lib/ceremony/signature-identity";
import { ERASED, eraseRecipient, planErasure } from "@/lib/gdpr/erase-recipient";

async function main() {
  const flag = process.argv.indexOf("--email");
  const email = flag >= 0 ? process.argv[flag + 1] : undefined;
  if (!email) {
    console.error('Usage: npx tsx scripts/erase-recipient.ts --email "<address>" [--confirm]');
    process.exit(1);
  }

  if (!process.argv.includes("--confirm")) {
    const scope = await planErasure(db, email);
    if (scope.recipientRows === 0) {
      console.error(`No recipient rows for ${email}: nothing to erase.`);
      process.exit(1);
    }
    console.log("DRY RUN: pass --confirm to apply. Would erase:");
    console.log(`  recipients.name/email/decline_reason   ${scope.recipientRows} row(s)`);
    console.log(`  access_log.ip/user_agent               all rows on ${scope.documentIds.length} document(s)`);
    console.log(`  job_outbox rows carrying the address   ${scope.jobRows}`);
    console.log("  api_idempotency / webhook_deliveries / email_bounces carrying the address");
    console.log("  saved 'remember my signature' mark (row and image), if any");
    console.log("\nRetained (Art. 17(3)(e)): audit_events, fields, chain_anchors,");
    console.log("artifact_revisions, every stored object, and documents.deleted_at.");
    return;
  }

  const { scope, runningJobs, chains } = await eraseRecipient(db, email);
  if (scope.recipientRows === 0) {
    console.error(`No recipient rows for ${email}: nothing to erase.`);
    process.exit(1);
  }
  console.log(
    `Erased ${scope.recipientRows} recipient row(s) across ${scope.documentIds.length} document(s). Placeholder: ${ERASED}`,
  );
  // The signer's remembered signature is withdrawn consent, not evidence: its own table and its own image,
  // referenced by no hash. Forgetting it never touches the audit chain re-verified below.
  if (await forgetSignature(db, email)) console.log("Deleted the saved signature (row and image).");
  if (runningJobs.length > 0) {
    // Not silent, and not fatal: those rows are legitimately mid-flight and
    // are gone within a lease. Re-running the script clears them.
    console.warn(
      `WARNING: ${runningJobs.length} job_outbox row(s) were RUNNING and still carry the address ` +
        `(${runningJobs.map((r) => `${r.kind}/${r.id}`).join(", ")}). Re-run once they settle.`,
    );
  }

  console.log(`\nRe-verifying the audit chain on ${chains.length} document(s)…`);
  for (const c of chains) {
    console.log(c.ok ? `  ok     ${c.documentId}` : `  BROKEN ${c.documentId} at seq ${c.brokenAtSeq}`);
  }
  const broken = chains.filter((c) => !c.ok).length;
  if (broken > 0) {
    console.error(
      `\n${broken} document(s) no longer reconcile. This is an INCIDENT, not a completed ` +
        `request: either the chain was already broken or something outside this script ` +
        `edited it. Do not reply to the data subject until it is explained.`,
    );
    process.exit(1);
  }
  console.log("\nAll chains reconcile. Reply in writing.");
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
