import type { SuiteRecord } from "@codefox/shared/contracts/suite-graph.ts";
import { and, desc, eq, isNull, or } from "drizzle-orm";
import type { User } from "@/lib/auth/bootstrap";
import type { DbOrTx } from "@/lib/db/client";
import { documents } from "@/lib/db/schema";
import { documentMatches } from "@/lib/documents/service";
import { visibleToViewer } from "@/lib/documents/visibility";
import { documentPins } from "./pin";
import { SUITE_DOCUMENT_COLUMNS, toSuiteRecord } from "./record";

/**
 * Documents whose title or a recipient's name or address holds `q`
 * (`documentMatches`), or whose id `q` is, newest first, among those this
 * person may see. The dashboard list's own clause
 * (`visibleToViewer`, with the address, so the share arm counts), never the
 * owner-only scope `search_documents` keeps for an API key.
 *
 * A completed document carries its pin for a Library room once its seal is
 * settled (`./pin.ts`); the id match is how Library asks for the pin of the
 * one its picker offered.
 */
export async function findDocuments(
  dbx: DbOrTx,
  reader: User,
  q: string,
  limit: number,
  origin: string,
): Promise<SuiteRecord[]> {
  const rows = await dbx
    .select({ ...SUITE_DOCUMENT_COLUMNS, testMode: documents.testMode })
    .from(documents)
    .where(
      and(
        eq(documents.kind, "document"),
        isNull(documents.deletedAt),
        isNull(documents.archivedAt),
        visibleToViewer({ id: reader.id, role: reader.role, email: reader.email }),
        or(eq(documents.id, q.trim()), documentMatches(q)),
      ),
    )
    .orderBy(desc(documents.createdAt), desc(documents.id))
    .limit(limit);
  const now = new Date();
  const pins = await documentPins(dbx, rows, now);
  return rows.map((doc) => {
    const pin = pins.get(doc.id);
    return { ...toSuiteRecord(doc, origin, now), ...(pin ? { pin } : {}) };
  });
}
