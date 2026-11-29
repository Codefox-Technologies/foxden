import { googlePanel } from "@/modules/integrations/panels";
import { signalsRoute } from "@/modules/integrations/panel-routes";

export const runtime = "nodejs";

/** GET /api/integrations/google/signals?dealId=|leadId=|contactId=: mailbox warmth for the people. */
export const GET = signalsRoute(googlePanel);
