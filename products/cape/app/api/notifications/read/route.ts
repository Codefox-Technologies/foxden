import { consoleUser } from "@/lib/agent/api";
import { json } from "@/lib/admin/http";
import { markRead } from "@/lib/notifications/feed";
import { idsOf } from "../ids";

export const dynamic = "force-dynamic";

/** CC-31: POST mark `{ ids }` read, or every row with no ids. Same-origin only, scoped to the session's person. */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  return json({ marked: await markRead(user.id, await idsOf(req)) });
}
