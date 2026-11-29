import { db } from "@/lib/db/client";
import { listSealCertificates } from "@/lib/seal/certs";

export const dynamic = "force-dynamic";

/**
 * Seal-certificate fingerprint publication (spec §6): one SHA-256
 * fingerprint per line, the active certificate first, then historical
 * ones — so any artifact ever sealed by this instance can be checked
 * offline against a published fingerprint.
 */
export async function GET() {
  const rows = await listSealCertificates(db); // oldest first
  const active = rows.filter((r) => r.activeTo === null);
  const historical = rows.filter((r) => r.activeTo !== null);
  const lines = [...active, ...historical].map((r) => r.fingerprintSha256);
  return new Response(lines.length ? `${lines.join("\n")}\n` : "", {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
