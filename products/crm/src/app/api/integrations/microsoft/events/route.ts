import { microsoftPanel } from "@/modules/integrations/panels";
import { eventsRoute } from "@/modules/integrations/panel-routes";

export const runtime = "nodejs";

/** GET /api/integrations/microsoft/events?dealId=|leadId=|contactId=: upcoming Outlook meetings with the people. */
export const GET = eventsRoute(microsoftPanel);
