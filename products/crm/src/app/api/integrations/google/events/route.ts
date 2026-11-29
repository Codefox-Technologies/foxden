import { googlePanel } from "@/modules/integrations/panels";
import { eventsRoute } from "@/modules/integrations/panel-routes";

export const runtime = "nodejs";

/** GET /api/integrations/google/events?dealId=|leadId=|contactId=: upcoming meetings with the people. */
export const GET = eventsRoute(googlePanel);
