import { json, requireRole } from "@/lib/admin/http";
import { listWaiting } from "@/lib/lead/queue";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await requireRole(req, "lead");
  if (user instanceof Response) return user;
  return json(await listWaiting());
}
