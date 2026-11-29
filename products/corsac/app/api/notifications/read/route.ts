import { requireApiUser } from "@/lib/auth/require-api-user";
import { db } from "@/lib/db/client";
import { markRead } from "@/lib/notifications/service";

/**
 * POST /api/notifications/read — mark the user's notifications read. Body
 * `{ ids: string[] }` marks that set; an empty/absent body marks all of them.
 * Always scoped to the session user, so ids belonging to anyone else are a
 * no-op rather than a leak.
 */
export async function POST(req: Request): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;

  let ids: string[] | undefined;
  try {
    const body = (await req.json()) as { ids?: unknown };
    if (Array.isArray(body?.ids)) ids = body.ids.filter((x): x is string => typeof x === "string");
  } catch {
    // No/invalid body → mark all.
  }

  const marked = await markRead(db, user.id, ids);
  return Response.json({ marked });
}
