import { consoleUser } from "@/lib/agent/api";
import { json } from "@/lib/admin/http";
import { clearFeed, feed } from "@/lib/notifications/feed";
import { idsOf } from "./ids";

export const dynamic = "force-dynamic";

/** CC-31: GET the signed-in person's bell (`{ unread, data }`); the user is the session's, never a parameter. Chrome, not an MCP tool. */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  return json(await feed(user.id));
}

/** DELETE: clear `{ ids }`, or the whole feed with no ids. Same-origin only; another person's ids are a no-op. */
export async function DELETE(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  return json({ cleared: await clearFeed(user.id, await idsOf(req)) });
}
