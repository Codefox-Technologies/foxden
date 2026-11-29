import { routeUser } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { crossOrigin, unauthorized } from "@/lib/files/http";
import { applyLibraryUpdate, libraryUpdatesStatus } from "@/lib/updater";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };
const adminsOnly = () => Response.json({ error: "forbidden", message: "Only a manager can update this install." }, { status: 403 });

/**
 * Settings > Updates (app/(app)/settings/updates). The answers are the suite's (`@codefox/shared/updates/status`); this
 * file is the part that is Library's: who may ask. An organisation admin only, since this shows and drives the
 * install's own upgrade path. There is no PATCH: the automatic-updates switch is the sidecar's
 * (`foxden update --auto on|off`).
 */
export async function GET(): Promise<Response> {
  const user = await routeUser();
  if (!user) return unauthorized();
  if (user.role !== "admin") return adminsOnly();
  return Response.json(
    await libraryUpdatesStatus(),
    { headers: NO_STORE },
  );
}

export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return crossOrigin();
  const user = await routeUser();
  if (!user) return unauthorized();
  if (user.role !== "admin") return adminsOnly();
  const body = await request.json().then(
    (parsed: unknown) => (parsed && typeof parsed === "object" ? parsed : {}),
    () => undefined,
  );
  const answer = await applyLibraryUpdate(body);
  return Response.json(answer.body, { status: answer.status, headers: NO_STORE });
}
