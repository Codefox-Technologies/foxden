import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { patchQueue, queuePatch, theQueue } from "@/lib/admin/queue";

export const dynamic = "force-dynamic";

async function resolve(req: Request, write: boolean) {
  const user = await requireRole(req, "admin", write);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const queue = await theQueue(tenantId);
  if (queue === "ambiguous") return json({ code: "queue_ambiguous" }, 409);
  return { user, queue, tenantId };
}

export async function GET(req: Request) {
  const r = await resolve(req, false);
  if (r instanceof Response) return r;
  return json({ queue: r.queue });
}

export async function PATCH(req: Request) {
  const r = await resolve(req, true);
  if (r instanceof Response) return r;
  const body = await readBody(req, queuePatch);
  if (body instanceof Response) return body;
  return json({ queue: await patchQueue({ userId: r.user.id, req }, r.queue.id, body, r.tenantId) });
}
