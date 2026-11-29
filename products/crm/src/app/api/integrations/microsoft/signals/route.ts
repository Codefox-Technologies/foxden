import { microsoftPanel } from "@/modules/integrations/panels";
import { signalsRoute } from "@/modules/integrations/panel-routes";

export const runtime = "nodejs";

/** GET /api/integrations/microsoft/signals?dealId=|leadId=|contactId=: Outlook mailbox warmth for the people. */
export const GET = signalsRoute(microsoftPanel);
