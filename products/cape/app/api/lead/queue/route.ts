import { json, requireRole } from "@/lib/admin/http";
import { listWaiting } from "@/lib/lead/queue";

export const dynamic = "force-dynamic";

/** Plan 04 Phase 1: the Waiting strip — every caller waiting in a queue now, in offer order. Polled every 2 s. */
export async function GET(req: Request) {
  const user = await requireRole(req, "lead");
  if (user instanceof Response) return user;
  return json(await listWaiting());
}
