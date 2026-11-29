import { eq } from "drizzle-orm";
import { apiGate } from "@/lib/api/gate";
import { problem } from "@codefox/shared/http/problems";
import { db } from "@/lib/db/client";
import { exports as exportsTable, forms } from "@/lib/db/schema";
import { exportFileName } from "@/lib/exports/csv";
import { verifyExportSig } from "@/lib/exports/sign";
import { getExportStatus } from "@/lib/exports/status";
import { contentDispositionFor } from "@/lib/files/signed-url";
import { getObjectStream } from "@/lib/storage";

type Ctx = { params: Promise<{ id: string }> };

/** One body for every miss — bad sig, expired, unknown id, not ready. No oracle. */
const EXPORT_NOT_FOUND = "There is no export with that id";

/**
 * GET /api/v1/exports/{id} — two modes on one path (Task 7's route inventory
 * counts this file once):
 *
 * - `?exp&sig` present: the signed download. The sig IS the authorization
 *   (the /api/public/files capability-URL rule — no bearer, no Origin check),
 *   uniform 404 for every failure. It expires when the CSV's 7-day retention
 *   does, so a URL can never outlive its file.
 * - otherwise: bearer-authed status JSON. The export id is not form-scoped at
 *   the wire — any read key sees any export, exactly as any dashboard
 *   operator would (single-operator instance, no per-form ACL).
 */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const { id } = await ctx.params;
  const url = new URL(req.url);

  if (url.searchParams.has("sig") || url.searchParams.has("exp")) {
    if (!verifyExportSig(id, url.searchParams.get("exp"), url.searchParams.get("sig"))) {
      return problem(404, "Not found", EXPORT_NOT_FOUND);
    }
    const [row] = await db.select({ status: exportsTable.status, storageKey: exportsTable.storageKey, createdAt: exportsTable.createdAt, formKey: forms.key })
      .from(exportsTable).innerJoin(forms, eq(forms.id, exportsTable.formId)).where(eq(exportsTable.id, id)).limit(1);
    if (!row || row.status !== "ready" || !row.storageKey) {
      return problem(404, "Not found", EXPORT_NOT_FOUND);
    }
    return new Response(getObjectStream(row.storageKey), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": contentDispositionFor(exportFileName(row.formKey, row.createdAt), false),
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      },
    });
  }

  const gate = await apiGate(req, "read");
  if (gate instanceof Response) return gate;
  const status = await getExportStatus(id);
  if (!status) return problem(404, "Not found", EXPORT_NOT_FOUND, gate.headers);
  return Response.json(status, { headers: gate.headers });
}
