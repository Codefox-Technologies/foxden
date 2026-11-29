import { microsoftPanel } from "@/modules/integrations/panels";
import { messagesRoute } from "@/modules/integrations/panel-routes";

export const runtime = "nodejs";

/** GET /api/integrations/microsoft/messages?dealId=|leadId=|contactId=&q=&skip= */
export const GET = messagesRoute(microsoftPanel);
