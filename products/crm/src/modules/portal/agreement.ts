import { eq } from "drizzle-orm";
import { readStoredFile } from "@/modules/client-record/store";
import type { DbOrTx } from "@/db/client";
import { partners } from "@/db/schema";

/**
 * A partner's own signed agreement, handed back to them (the portal redesign
 * of 13 October: "their agreement and documents"; P-0 had left it for later).
 *
 * Scoped like every portal read: the partner id comes from the session, and it
 * is the only key. There is no file id in the request to swap for someone
 * else's. The path is derived only from `agreement_stored_name`, a value the app
 * generated on upload, and `path.basename` strips any directory in it, exactly
 * as the staff download does, so even a tampered row cannot reach outside the
 * uploads directory.
 *
 * The agreement LINK on the partner row is not offered: it is a staff note of
 * where the template lives, and on this instance it points into a private
 * repository.
 *
 * See `./auth.ts` for why this module registers no MCP tools.
 */
export async function readPortalAgreement(
  db: DbOrTx,
  partnerId: string,
): Promise<{ bytes: Buffer; fileName: string; contentType: string } | null> {
  if (!partnerId) return null;
  const row = (
    await db
      .select({
        storedName: partners.agreementStoredName,
        fileName: partners.agreementFileName,
        contentType: partners.agreementContentType,
      })
      .from(partners)
      .where(eq(partners.id, partnerId))
      .limit(1)
  )[0];
  if (!row?.storedName) return null;
  const bytes = await readStoredFile(row.storedName);
  if (!bytes) return null;
  return {
    bytes,
    fileName: (row.fileName || "agreement").replace(/["\r\n]/g, "_"),
    contentType: row.contentType || "application/octet-stream",
  };
}
