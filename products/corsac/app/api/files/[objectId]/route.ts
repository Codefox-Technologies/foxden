import { and, eq, inArray } from "drizzle-orm";
import { serveSuiteFile } from "@codefox/shared/files/serve.ts";
import { db } from "@/lib/db/client";
import { artifactRevisions, documents } from "@/lib/db/schema";
import { libraryFilingPeer, suiteFileReaders, suiteFileSecretFor } from "@/lib/config/env";
import { libraryMayHave } from "@/lib/library/filing";
import { fennecMayHave } from "@/lib/suite/may-leave";
import { instanceOrgId } from "@/lib/suite/notify";
import { getObject } from "@/lib/storage";

/**
 * The only way a file leaves this product for another one. `@codefox/shared/files/serve.ts` checks that a peer
 * is paired, its signature, and that it signed for this instance's organisation. Then Corsac decides about the
 * object:
 * - Library may have exactly what Corsac files there: a completed, non-private, non-practice document's sealed
 * PDF, while an admin files signed documents (`lib/library/filing.ts`).
 * - The others (`SUITE_FILE_READERS`) may have a completed document's artifact when Fennec may be told of it
 * at all (`lib/suite/may-leave.ts`).
 * A peer shows what it fetches to every member, so a private or managers-only document is answered as an
 * object that is not there. A declined, voided or deleted document's artifact never leaves.
 * The org check is instance-wide: Corsac has no per-document organisation column yet. The identity service is
 * not consulted on purpose, because its outage must never break a live product. The peer decides which of its
 * people may see the record; this route decides whether the peer may have the file.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ objectId: string }> }) {
  const { objectId } = await ctx.params;
  const readers: Record<string, string | null> = Object.fromEntries(suiteFileReaders().map((app) => [app, suiteFileSecretFor(app)]));
  readers.library = libraryFilingPeer()?.secret ?? null;

  return serveSuiteFile({
    request,
    objectId,
    readers,
    orgId: instanceOrgId(),
    resolve: async ({ app }) => {
      if (app === "library") return libraryMayHave(db, objectId);
      const [row] = await db
        .select({ documentId: documents.id, fileKey: artifactRevisions.fileKey, title: documents.title, completedAt: documents.completedAt, deletedAt: documents.deletedAt })
        .from(artifactRevisions)
        .innerJoin(documents, eq(documents.id, artifactRevisions.documentId))
        .where(and(eq(artifactRevisions.id, objectId), inArray(artifactRevisions.kind, ["sealed", "timestamped"])))
        .limit(1);
      if (!row || row.deletedAt || !(await fennecMayHave(db, row.documentId))) return { ok: false, code: "not_found" };
      if (!row.completedAt) return { ok: false, code: "not_exportable" };
      const bytes = await getObject(row.fileKey);
      return { ok: true, body: new Uint8Array(bytes), size: bytes.length, contentType: "application/pdf", filename: `${row.title}.pdf`, disposition: "inline" };
    },
  });
}
