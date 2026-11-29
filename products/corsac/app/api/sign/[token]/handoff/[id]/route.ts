import { z } from "zod/v3";
import { commitHandoff, discardHandoff, handoffStatus } from "@/lib/ceremony/handoff";
import { extractMeta, parseBody, toResponse } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";

type Ctx = { params: Promise<{ token: string; id: string }> };

/** The desktop's poll: has the phone delivered anything yet? */
export async function GET(req: Request, ctx: Ctx) {
  try {
    const { token, id } = await ctx.params;
    return Response.json(await handoffStatus(db, token, id, extractMeta(req)));
  } catch (e) {
    return toResponse(e);
  }
}

const decisionSchema = z.object({ decision: z.enum(["accept", "discard"]) });

/** The human gate: the desktop signer accepts the proposed ink, or rejects it. */
export async function POST(req: Request, ctx: Ctx) {
  try {
    const { token, id } = await ctx.params;
    const body = await parseBody(req, decisionSchema);
    const meta = extractMeta(req);
    if (body.decision === "discard") {
      await discardHandoff(db, token, id, meta);
      return Response.json({ ok: true });
    }
    // Return the field the commit wrote, so the desktop paints it without a
    // second round trip (and without re-POSTing the field, which would apply
    // the recipient's master adoption instead of the ink they just accepted).
    return Response.json(await commitHandoff(db, token, id, meta));
  } catch (e) {
    return toResponse(e);
  }
}
