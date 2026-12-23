import { cookies, headers } from "next/headers";
import { withReadSnapshot } from "@/lib/db/tx";
import type { PortalActor } from "../contract";
import { requestHostOf, resolvePortalOrigin, type PortalOrigin } from "./request";
import { PORTAL_COOKIE, portalActorFromToken } from "./session";

/** BASE_URL's host or a verified custom host; null: answer 404. */
export async function currentPortalOrigin(): Promise<PortalOrigin | null> {
  const h = await headers();
  return withReadSnapshot((tx) => resolvePortalOrigin(tx, requestHostOf(h)));
}

/** Only the portal cookie is read: a staff session cookie on the same request is never consulted. */
export async function currentPortalActorFromRequest(): Promise<PortalActor | null> {
  const token = (await cookies()).get(PORTAL_COOKIE)?.value;
  if (!token) return null;
  const origin = await currentPortalOrigin();
  return origin ? portalActorFromToken(token, origin) : null;
}
