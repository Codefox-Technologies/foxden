import { z } from "zod/v3";
import { requestMeta } from "@/lib/admin/access-log";
import { json, readBody, requireRole } from "@/lib/admin/http";
import { namedUnavailable } from "@/lib/agent/api";
import { readLeadSupervision } from "@/lib/engine/supervise";
import { superviseAvailability, superviseStart } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const lead = await requireRole(req, "lead");
  if (lead instanceof Response) return lead;
  return json({ supervision: await readLeadSupervision(lead.id, (await superviseAvailability()) ?? undefined) });
}

const body = z.object({ interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/), mode: z.enum(["listen", "whisper", "barge"]) }).strict();

export async function POST(req: Request) {
  const lead = await requireRole(req, "lead", true);
  if (lead instanceof Response) return lead;
  const input = await readBody(req, body);
  if (input instanceof Response) return input;
  let result;
  try { result = await superviseStart({ leadUserId: lead.id, ...input, ...requestMeta(req) }); }
  catch (error) { return json({ code: namedUnavailable(error, "engine_unavailable") }, 503); }
  if (result.status === "refused") return json({ code: result.reason }, result.reason === "not_found" ? 404 : 409);
  return json({ supervisionId: result.supervisionId, monitorSessionId: result.monitorSessionId, generation: result.generation,
    joinToken: result.joinToken, expiresAt: result.expiresAt, credential: result.credential });
}
