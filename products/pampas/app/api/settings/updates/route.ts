import { updatesRoute } from "@codefox/shared/updates/settings-route.ts";
import { requireApiUser } from "@/lib/auth/require-api-user";
import { PAMPAS_UPDATER } from "@/lib/updater";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function admin(): Promise<Response | null> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  if (user.role !== "admin") return Response.json({ code: "forbidden" }, { status: 403 });
  return null;
}

export const { GET, POST } = updatesRoute({ updater: PAMPAS_UPDATER, guard: admin });
