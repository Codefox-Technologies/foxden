import { consoleUser, unavailable } from "@/lib/agent/api";
import { claimAgentSession } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

/**
 * A new claim supersedes the agent's previous session and its live legs. `resume`: the console is resuming by itself (a
 * reload, a reconnect), not a Go available click, so the session keeps its miss count and Away.
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const body: unknown = await req.json().catch(() => null);
  const resume = typeof body === "object" && body !== null && (body as { resume?: unknown }).resume === true;
  try {
    return Response.json(await claimAgentSession({ userId: user.id, userAgent: req.headers.get("user-agent")?.slice(0, 256) ?? null, ...(resume ? { resume } : {}) }),
      { headers: { "cache-control": "no-store" } });
  } catch (error) { return unavailable(error); }
}
