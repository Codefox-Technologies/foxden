import { microsoftPanel } from "@/modules/integrations/panels";
import { importRoute } from "@/modules/integrations/panel-routes";

export const runtime = "nodejs";

/** POST: import one Outlook message onto a timeline (`importRoute` says how). */
export const POST = importRoute(microsoftPanel);
