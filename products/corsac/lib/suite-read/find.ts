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
 * Only among those this person may see: the dashboard list's own clause (`visibleToViewer`, with the address,
 * so shares count), never the owner-only scope of an API key. Matching by id is how Library asks for a
 * document's pin (`./pin.ts`).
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
