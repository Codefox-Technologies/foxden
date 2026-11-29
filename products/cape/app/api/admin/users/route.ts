import { json, requireRole } from "@/lib/admin/http";
import { listUsers } from "@/lib/admin/users";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  return json({ users: await listUsers() });
}
