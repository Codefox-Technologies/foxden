import { withKeyProbe } from "./http";
import type { CheckOptions } from "@/lib/audit/write";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { APP_SLOTS, checkApp, type AppState } from "./clients";
import { callbackUrl } from "./connect";
import * as linkedinApi from "./networks/linkedin.server";

export async function checkSlot(db: Db, by: User, slot: keyof typeof APP_SLOTS, options: CheckOptions = {}): Promise<Refused | AppState> {
  if (slot === "linkedinProfiles" || slot === "linkedinPages") {
    return withKeyProbe(() => checkApp(db, by, APP_SLOTS[slot], (app) => linkedinApi.checkApp({ clientId: app.clientId, clientSecret: app.secret, redirectUri: callbackUrl("linkedin") }), undefined, options));
  }
  if (slot === "meta") {
    const { checkApp: checkMeta } = await import("./networks/meta.server");
    return withKeyProbe(() => checkApp(db, by, APP_SLOTS.meta, (app) => checkMeta({ appId: app.clientId, appSecret: app.secret }), undefined, options));
  }
  const { serviceRouteOf } = await import("./service-accounts");
  const { isServiceId } = await import("./services");
  return withKeyProbe(() => checkApp(db, by, APP_SLOTS.service, (app) => serviceRouteOf({ id: isServiceId(app.config.service) ? app.config.service : isServiceId(app.clientId) ? app.clientId : "zernio", practice: app.config.practice === true }).checkKey(app.secret), undefined, options));
}
