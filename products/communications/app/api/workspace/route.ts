import { inboxSourceFromEnv } from "@codefox/shared/notifications/inbox-http";
import { getDatabase } from "@/lib/db/client";
import { getWorkspace } from "@/lib/domain/staff";
import { requireStaff } from "@/lib/http/auth";
import { accountFace } from "@/lib/org";
import { dataResponse, routeResponse } from "@/lib/http/response";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const workspace = await getWorkspace(db, await requireStaff(request, db));
    // The rail's face for the signed-in operator: Admin's name and photo while Admin is connected, Culpeo's own name alone.
    // And where the bell reads: the suite's inbox in Admin while connected, else Culpeo's own routes.
    return dataResponse({
      ...workspace,
      face: await accountFace({ email: workspace.user.email, name: workspace.user.name }),
      inbox: inboxSourceFromEnv(process.env, "/api/notifications"),
    });
  });
}
