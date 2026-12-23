import { consoleUser } from "@/lib/agent/api";
import { callOutcomeSetFor } from "@/lib/campaigns/outcome-sets";

export const dynamic = "force-dynamic";

const headers = { "cache-control": "no-store" };

/** Only for an agent who had a leg on the call. */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const id = new URL(req.url).searchParams.get("interactionId") ?? "";
  if (!/^int_[A-Za-z0-9]{16}$/.test(id)) return Response.json({ code: "invalid_request" }, { status: 400, headers });
  const outcomeSet = await callOutcomeSetFor(user.id, id);
  return outcomeSet ? Response.json({ outcomeSet }, { headers }) : Response.json({ code: "not_found" }, { status: 404, headers });
}
