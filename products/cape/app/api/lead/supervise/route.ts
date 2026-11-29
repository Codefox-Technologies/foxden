import { z } from "zod/v3";
import { requestMeta } from "@/lib/admin/access-log";
import { json, readBody, requireRole } from "@/lib/admin/http";
import { namedUnavailable } from "@/lib/agent/api";
import { readLeadSupervision } from "@/lib/engine/supervise";
import { superviseAvailability, superviseStart } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

/** Stage 5e: the lead's monitor strip — her open supervision, or one that ended in the last minute (to say why). Its
 * mode keys say what the line can do as the engine sees it (`superviseAvailability`). */
export async function GET(req: Request) {
  const lead = await requireRole(req, "lead");
  if (lead instanceof Response) return lead;
  return json({ supervision: await readLeadSupervision(lead.id, (await superviseAvailability()) ?? undefined) });
}

const body = z.object({ interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/), mode: z.enum(["listen", "whisper", "barge"]) }).strict();

/**
 * Stage 5e (plan 04 Phase 4): Listen / Whisper / Barge on an agent's call. The engine decides (and logs the start);
 * the reply carries the lead's join token and her `monitor` browser credential, which her page uses to join exactly as
 * a console does. A refusal is a 409 naming why (`not_found` a 404); a failed decision or mint a 503.
 */
export async function POST(req: Request) {
  const lead = await requireRole(req, "lead", true);
  if (lead instanceof Response) return lead;
  const input = await readBody(req, body);
  if (input instanceof Response) return input;
  let result;
  try { result = await superviseStart({ leadUserId: lead.id, ...input, ...requestMeta(req) }); }
  // The engine's named refusal where it gave one (no join app, no phone provider, reconnecting), so the strip says why.
  catch (error) { return json({ code: namedUnavailable(error, "engine_unavailable") }, 503); }
  if (result.status === "refused") return json({ code: result.reason }, result.reason === "not_found" ? 404 : 409);
  return json({ supervisionId: result.supervisionId, monitorSessionId: result.monitorSessionId, generation: result.generation,
    joinToken: result.joinToken, expiresAt: result.expiresAt, credential: result.credential });
}
