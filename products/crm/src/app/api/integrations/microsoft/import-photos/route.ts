import { microsoftPanel } from "@/modules/integrations/panels";
import { photosRoute } from "@/modules/integrations/panel-routes";

export const runtime = "nodejs";

/** POST: fill contact avatars from the Microsoft 365 directory (real provider only). */
export const POST = photosRoute(microsoftPanel);
