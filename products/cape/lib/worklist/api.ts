import { z } from "zod/v3";
import { consoleUser, unavailable } from "@/lib/agent/api";
import { changeWorklist } from "@/lib/voice/inbound";

const noStore = { "cache-control": "no-store" };
const doneBody = z.object({ note: z.string().max(500).optional() }).strict();

/** The user comes from the session, never the body. */
export async function worklistChange(req: Request, { id, action }: { id: string; action: string }): Promise<Response> {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  if (action !== "claim" && action !== "release" && action !== "done") return Response.json({ code: "not_found" }, { status: 404, headers: noStore });
  if (!/^wli_[A-Za-z0-9]{16}$/.test(id)) return Response.json({ code: "invalid_request" }, { status: 400, headers: noStore });
  let note: string | null = null;
  if (action === "done") {
    // An empty body is `{}`; anything else must be the strict shape.
    const text = await req.text();
    if (text.trim()) {
      const parsed = (() => { try { return doneBody.safeParse(JSON.parse(text)); } catch { return null; } })();
      if (!parsed?.success) return Response.json({ code: "invalid_request" }, { status: 400, headers: noStore });
      note = parsed.data.note ?? null;
    }
  }
  let result;
  try { result = await changeWorklist({ userId: user.id, itemId: id, action, note }); } catch (error) { return unavailable(error); }
  if (result.status === "ok") return Response.json({ ok: true }, { headers: noStore });
  if (result.code === "not_found") return Response.json({ code: "not_found" }, { status: 404, headers: noStore });
  return Response.json({ code: result.code, ...(result.code === "already_claimed" ? { claimedBy: result.claimedBy ?? null } : {}) }, { status: 409, headers: noStore });
}
