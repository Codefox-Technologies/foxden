import { z } from "zod/v3";
import { consoleUser, readJson } from "@/lib/agent/api";
import { skipLead } from "@/lib/lists/preview";
import { soleTenantId } from "@/lib/worklist/query";

export const dynamic = "force-dynamic";

const body = z.object({ leadId: z.string().regex(/^led_[A-Za-z0-9]{16}$/) }).strict();

/** `POST /api/agent/preview/skip { leadId }` (plan 03 P6): Skip, or Next lead after a call. 200 { status: "skipped" | "closed" } · 409 { code } */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const input = await readJson(req, body);
  if (input instanceof Response) return input;
  const tenantId = await soleTenantId();
  const r = tenantId ? await skipLead({ userId: user.id, tenantId, leadId: input.leadId }) : { status: "refused" as const, reason: "not_found" as const };
  const headers = { "cache-control": "no-store" };
  return r.status === "refused" ? Response.json({ code: r.reason }, { status: 409, headers }) : Response.json(r, { headers });
}
