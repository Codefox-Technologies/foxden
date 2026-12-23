import { consoleUser } from "@/lib/agent/api";
import { json, readBody, theTenant } from "@/lib/admin/http";
import { listContacts, tenantClients } from "@/lib/contacts/contacts";
import { searchInput } from "@/lib/contacts/input";

export const dynamic = "force-dynamic";

/** A POST, so a number someone searches for never sits in an address or a server log. */
export async function POST(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, searchInput);
  if (body instanceof Response) return body;
  const [list, clients] = await Promise.all([listContacts(tenantId, user, body), tenantClients(tenantId)]);
  return json({ ...list, clients });
}
