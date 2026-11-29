import { z } from "zod/v3";
import { clientIp } from "@/lib/auth/request-guard";
import { captureHandoff } from "@/lib/ceremony/handoff";
import { MAX_SIGNATURE_BASE64_CHARS, parseBody, toResponse } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";
import { rateLimit } from "@codefox/shared/http/rate-limit";

const bodySchema = z.object({
  handoffId: z.string().min(1).max(64),
  pngBase64: z.string().max(MAX_SIGNATURE_BASE64_CHARS, "Signature image is larger than 200 KB"),
});

/**
 * The phone's upload. This writes bytes and a claim; it writes NOTHING to the
 * hash chain. The ink is a proposal until the human in the verified desktop
 * session accepts it.
 *
 * The ip and user agent recorded here are what the phone says about itself.
 * They are stored as claims on the row and travel into the audit payload, never
 * into an event's actor — the actor of a handoff event is the desktop, which is
 * the only participant that authenticated anything.
 */
export async function POST(req: Request) {
  try {
    const body = await parseBody(req, bodySchema);
    // Keyed on the handoff, not the caller's IP: the handoff id is the one
    // identifier in this request the caller cannot rotate.
    if (!rateLimit("handoff-deliver", body.handoffId, { max: 10, windowMs: 10 * 60_000 })) {
      return Response.json({ error: "Too many attempts. Try again shortly." }, { status: 429 });
    }
    await captureHandoff(db, body.handoffId, Buffer.from(body.pngBase64, "base64"), {
      ip: clientIp(req),
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return Response.json({ ok: true });
  } catch (e) {
    return toResponse(e);
  }
}
