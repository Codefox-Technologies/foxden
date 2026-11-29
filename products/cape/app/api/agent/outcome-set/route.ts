import { consoleUser } from "@/lib/agent/api";
import { callOutcomeSetFor } from "@/lib/campaigns/outcome-sets";

export const dynamic = "force-dynamic";

const headers = { "cache-control": "no-store" };

/**
 * Plan 03 P7: `GET /api/agent/outcome-set?interactionId=…` → { outcomeSet: CallOutcomeSet } — the outcomes this call's
 * wrap-up takes: the version it was dialled under (a campaign's set, else the built-in outbound one), or the built-in
 * inbound set. Only for an agent who had a leg on the call (404 otherwise). Stage 8b-2's console draws its keys from it.
 */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const id = new URL(req.url).searchParams.get("interactionId") ?? "";
  if (!/^int_[A-Za-z0-9]{16}$/.test(id)) return Response.json({ code: "invalid_request" }, { status: 400, headers });
  const outcomeSet = await callOutcomeSetFor(user.id, id);
  return outcomeSet ? Response.json({ outcomeSet }, { headers }) : Response.json({ code: "not_found" }, { status: 404, headers });
}
