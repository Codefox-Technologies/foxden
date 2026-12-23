import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { discardHeldEmail, listHeldEmails, sendHeldEmail } from "@/lib/ai/step/drafts";
import { errorResponse, jsonBody, sessionActor } from "@/lib/io/http";

/**
 * Session only: no API key or MCP credential sends an AI draft. A send is refused if the `to` field no longer
 * holds the addresses the person was shown, and goes at most once.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const recordId = (await params).id;
  try {
    return Response.json({ drafts: await withReadSnapshot((tx) => listHeldEmails(tx, actor, recordId)) });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const body = await jsonBody(req, 64 * 1024);
  if (body instanceof Response) return body;
  const b = (body ?? {}) as { draft?: unknown; action?: unknown; subject?: unknown; body?: unknown; to?: unknown };
  try {
    if (b.action === "discard") {
      await withCommandTx((tx) => discardHeldEmail(tx, actor, b.draft));
      return Response.json({ ok: true });
    }
    if (b.action !== "send") return Response.json({ error: { code: "validation", message: "Say send or discard." } }, { status: 422 });
    if (!Array.isArray(b.to)) return Response.json({ error: { code: "validation", message: "Say who you saw it going to." } }, { status: 422 });
    const r = await withCommandTx((tx) => sendHeldEmail(tx, actor, { draftId: b.draft, subject: b.subject, body: b.body, to: b.to }));
    return Response.json(r, { status: 202 });
  } catch (e) {
    return errorResponse(e);
  }
}
