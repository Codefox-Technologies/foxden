import { requireApiUser } from "@/lib/auth/require-api-user";
import { markRead } from "@/lib/notifications/service";
import { idsOf } from "../ids";

export const dynamic = "force-dynamic";

/** POST /api/notifications/read: mark `{ ids }` read, or every row with no ids. Scoped to the session's person. */
export async function POST(req: Request): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  return Response.json({ marked: await markRead(user.id, await idsOf(req)) });
}
