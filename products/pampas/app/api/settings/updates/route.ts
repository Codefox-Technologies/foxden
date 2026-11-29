import { requireApiUser } from "@/lib/auth/require-api-user";
import { applyPampasUpdate, pampasUpdatesStatus } from "@/lib/updater";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Settings > Updates, over the suite's answers (`packages/shared/src/updates/status.ts`). This file is Pampas's part:
 * who may ask. Admins only, like the rest of the instance settings. The automatic-updates switch is the sidecar's
 * (`foxden update --auto on|off`), so there is no PATCH.
 */
async function admin(): Promise<Response | null> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  if (user.role !== "admin") return Response.json({ code: "forbidden" }, { status: 403 });
  return null;
}

export async function GET(): Promise<Response> {
  const refused = await admin();
  if (refused) return refused;
  return Response.json(await pampasUpdatesStatus());
}

export async function POST(req: Request): Promise<Response> {
  const refused = await admin();
  if (refused) return refused;
  const body = await req.json().then(
    (parsed) => (parsed && typeof parsed === "object" ? parsed : {}),
    () => undefined,
  );
  const a = await applyPampasUpdate(body);
  return Response.json(a.body, { status: a.status });
}
