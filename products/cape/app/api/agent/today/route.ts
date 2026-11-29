import { consoleUser } from "@/lib/agent/api";
import { agentToday } from "@/lib/agent/today";
import { awaitProjection } from "@/lib/reports/project";

export const dynamic = "force-dynamic";

/**
 * The console's Today strip (design pass Phase 3): the signed-in user's own calls, talk time and callbacks cleared
 * since local midnight (`agentToday`). Always "my day" — never another agent's, whatever the viewer's role — so it
 * needs no console session, only the sign-in. Read on mount, after each wrap-up save and every 5 minutes; never per
 * second. Since stage 4c it is read from the Reports projector (`report_agent_*`) in the same shape, after waiting up to
 * 3 s for the projector to fold in what was logged before the read — so the call just wrapped up is on the strip. A
 * query string is ignored: there is no way to ask for anyone else's day.
 */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  await awaitProjection();
  return Response.json(await agentToday(user.id), { headers: { "cache-control": "no-store" } });
}
