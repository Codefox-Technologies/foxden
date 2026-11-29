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
 * `GET /api/files/[objectId]` — one sealed artifact, to a verified suite peer.
 *
 * **This is the only way a file leaves this product for another one**, and the
 * only place the question "may that product read this?" is answered. Fennec
 * shows the signed SOW on a deal by calling here, and Vulpes Library fetches
 * the signed PDF it files; neither learns that Corsac keeps write-once objects
 * on a local disk.
 *
 * The suite's one file route (`@codefox/shared/files/serve.ts`) checks, in
 * order: that some peer is paired, the request's signature under the secret of
 * the app it names, and that it was signed for this instance's organisation.
 * Then Corsac decides about the object:
 *
 *  - **Library** (its door's pair secret, `LIBRARY_CORSAC_SECRET` with
 *    `LIBRARY_ORIGIN`) may have exactly what Corsac files there: a completed,
 *    non-private, non-practice document's sealed PDF, while an admin files
 *    signed documents (`lib/library/filing.ts`).
 *  - **The others** (`SUITE_FILE_READERS`, each with its `SUITE_FILE_SECRETS`
 *    pair) may have a completed document's artifact, when it is one Fennec
 *    may be told of at all (`lib/suite/may-leave.ts`): shared with the whole
 *    organisation, or the paper Fennec's own agent drew. A peer shows what it
 *    fetches to every member, so a private document's, or one only managers
 *    open, is answered as an object that is not there. A declined or voided
 *    document is sealed too, and its artifact is evidence for this product's
 *    own audit trail, not news for a CRM. A deleted document's never leaves.
 *
 * **Tenancy is instance-wide today**: Corsac has no per-document organisation
 * column yet (why `corsac` is still in `HOME_ORG_ONLY_APPS`), so the org check
 * compares the peer's signed org with `instanceOrgId()`. When
 * `documents.org_id` lands it becomes a per-row comparison here.
 *
 * The identity service is deliberately not consulted: an outage there must
 * never break a live product (`products/admin/apps/auth/AGENTS.md`, invariant
 * 1). The peer already decided which of *its* humans may see the record this
 * file hangs off; this route decides whether the peer may have the file.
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
