import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaffAdmin } from "@/lib/http/auth";
import { routeResponse } from "@/lib/http/response";
import { applyUpdate, updatesStatus } from "@/lib/updater";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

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
