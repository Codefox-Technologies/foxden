import { googlePanel } from "@/modules/integrations/panels";
import { photosRoute } from "@/modules/integrations/panel-routes";

export const runtime = "nodejs";

/** POST: fill contact avatars from the Workspace directory (real provider only). */
export const POST = photosRoute(googlePanel);
