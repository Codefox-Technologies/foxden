import { eq } from "drizzle-orm";
import { readStoredFile } from "@/modules/client-record/store";
import type { DbOrTx } from "@/db/client";
import { partners } from "@/db/schema";

/**
 * The partner id comes from the session and is the only key: there is no file id in the request to swap.
 * The path is derived only from the generated `agreement_stored_name`, and `path.basename` keeps a
 * tampered row inside the uploads directory. The agreement link on the partner row must not be offered: it
 * is a staff note that can point into a private place. No MCP tool for this module; see `./auth.ts`.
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
