import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaffAdmin } from "@/lib/http/auth";
import { routeResponse } from "@/lib/http/response";
import { applyUpdate, updatesStatus } from "@/lib/updater";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

// Settings > Updates. The answers are the suite's (`@codefox/shared/updates/status.ts`); this file is
// the part that is Culpeo's: who may ask. Administrators only, as the other instance-level routes are: this shows and
// drives the install's own upgrade path. The body is the panel's own shape, not this product's `{ data }` envelope.
// There is no PATCH: the automatic-updates switch is the sidecar's (`foxden update --auto on|off`).
export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    await requireStaffAdmin(request, getDatabase());
    return Response.json(await updatesStatus(), { headers: NO_STORE });
  });
}

export async function POST(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    await requireStaffAdmin(request, getDatabase());
    const body = await request.json().then(
      (parsed: unknown) => (parsed && typeof parsed === "object" ? parsed : {}),
      () => undefined,
    );
    const answer = await applyUpdate(body);
    return Response.json(answer.body, { status: answer.status, headers: NO_STORE });
  });
}
