/**
 * Verify a Corsac chain export offline — no database, no network, no instance.
 *
 *   npx tsx scripts/verify-export.ts --file chain.json
 *
 * Download the JSON from GET /verify/{vtoken}/chain (or /api/v1/documents/{id}/audit-log)
 * and check it on any machine: every event hash is re-derived from its own
 * canonical bytes, the chain is walked from genesis, the presented state is
 * replayed from the log, and each RFC 3161 anchor token is validated against
 * the head it claims to stamp.
 *
 * What this does NOT check: the CAdES/CMS seal on the signed PDF, and whether
 * the timestamp authority's certificate chains to a trusted root. Exit 0 means
 * the evidence log is internally consistent and anchored — not that the
 * document's signature was validated.
 */
import { readFileSync } from "node:fs";
import { verifyChainExport } from "@/lib/seal/verify-export";
import type { ChainExport } from "@/lib/seal/verify";

async function main() {
  const flag = process.argv.indexOf("--file");
  const file = flag >= 0 ? process.argv[flag + 1] : undefined;
  if (!file) {
    console.error("Usage: npx tsx scripts/verify-export.ts --file <chain-export.json>");
    process.exit(1);
  }

  const chain = JSON.parse(readFileSync(file, "utf8")) as ChainExport;
  const result = await verifyChainExport(chain);

  /** "FAILED at seq 4: <reason>", or just "FAILED: <reason>" for a whole-export fault. */
  const failed = (seq: number | null, reason: string) =>
    `FAILED${seq === null ? "" : ` at seq ${seq}`}: ${reason}`;

  console.log(`Document ${result.documentId}: ${result.eventCount} event(s)`);
  console.log(
    result.chain.ok
      ? "  chain           OK: every event hash re-derived from its own bytes"
      : `  chain           ${failed(result.chain.seq, result.chain.reason)}`,
  );
  console.log(
    result.presentedState.ok
      ? `  presented state OK: ${result.presentedState.checked} hash(es) replayed from the log`
      : `  presented state ${failed(result.presentedState.seq, result.presentedState.reason)}`,
  );
  if (result.anchors.length === 0) {
    console.log("  anchors         none: this export carries no RFC 3161 timestamp");
  }
  for (const a of result.anchors) {
    console.log(
      a.ok
        ? `  anchor seq ${a.seq}    OK: timestamped ${a.genTime}`
        : `  anchor seq ${a.seq}    FAILED: ${a.failures.join("; ")}`,
    );
  }
  console.log(result.ok ? "\nVERIFIED" : "\nFAILED");
  if (!result.ok) process.exit(1);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
