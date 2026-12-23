import { eq } from "drizzle-orm";
import { serveSuiteFile } from "@codefox/shared/files/serve.ts";
import { bugReportOrgId } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { files, responses } from "@/lib/db/schema";
import { sechuraPeer } from "@/lib/destinations/sechura";
import { servable } from "@/lib/files/signed-url";
import { sechuraFormHas } from "@/lib/sechura/doors";
import { getObject } from "@/lib/storage";

export const dynamic = "force-dynamic";

/**
 * To Sechura alone. The file must be servable (not purged, not past its retention, scanned clean), its response live,
 * and its form one with a Sechura destination. Anything else is not found.
 */
export async function GET(request: Request, { params }: { params: Promise<{ fileId: string }> }) {
  const { fileId } = await params;
  return serveSuiteFile({
    request,
    objectId: fileId,
    readers: { sechura: sechuraPeer()?.secret },
    orgId: bugReportOrgId(),
    resolve: async () => {
      const [row] = await db
        .select({ file: files, formId: responses.formId, deletedAt: responses.deletedAt })
        .from(files)
        .innerJoin(responses, eq(responses.id, files.responseId))
        .where(eq(files.id, fileId))
        .limit(1);
      if (!row || row.deletedAt !== null || !servable(row.file) || !(await sechuraFormHas(row.formId))) return { ok: false, code: "not_found" };
      const bytes = await getObject(row.file.storageKey);
      return { ok: true, body: new Uint8Array(bytes), size: bytes.length, contentType: row.file.sniffedMime ?? row.file.declaredMime, filename: row.file.name, disposition: "attachment" };
    },
  });
}
