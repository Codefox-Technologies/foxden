import { z } from "zod/v3";
import { clientIp } from "@/lib/auth/request-guard";
import { noteFailedResolve, resolveHandoff } from "@/lib/ceremony/handoff";
import { parseBody, toResponse } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";
import { rateLimit } from "@codefox/shared/http/rate-limit";

const bodySchema = z.object({ code: z.string().min(1).max(64) });

/**
 * The phone exchanges the code it scanned for a handoff it may deliver to.
 *
 * The per-IP limiter below is a courtesy, NOT the defence: clientIp() reads the
 * first unvalidated X-Forwarded-For hop, so an attacker rotates the header and
 * the bucket never fills. What actually protects the code is its ~71 bits of
 * entropy plus the durable per-handoff counter in noteFailedResolve, which
 * kills the row after a handful of wrong guesses and survives a restart.
 */
export async function POST(req: Request) {
  try {
    const body = await parseBody(req, bodySchema);
    if (!rateLimit("handoff-resolve", clientIp(req) ?? "unknown", { max: 30, windowMs: 10 * 60_000 })) {
      return Response.json({ error: "Too many attempts. Try again shortly." }, { status: 429 });
    }
    try {
      return Response.json(await resolveHandoff(db, body.code));
    } catch (e) {
      await noteFailedResolve(db, body.code);
      throw e;
    }
  } catch (e) {
    return toResponse(e);
  }
}
