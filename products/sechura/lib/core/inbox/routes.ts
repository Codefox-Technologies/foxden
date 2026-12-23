import { inboxRoutes } from "@codefox/shared/notifications/inbox-http.ts";
import { currentActor, isSameOrigin } from "@/lib/auth/cookies";
import { suiteInbox } from "./suite";

export const routes = inboxRoutes({
  ...suiteInbox, guard: isSameOrigin,
  me: async () => (await currentActor())?.principal.id ?? null,
});
