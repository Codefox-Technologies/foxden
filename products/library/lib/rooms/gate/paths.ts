/** Where a room's gate is for a visitor (the address grammar reserves `gate`): `/r/<t>/gate`, and where to go once it opens. */
import { roomPath } from "@/lib/outsiders/session";

/** A path back into this link's own pages, or null for anything else. */
export const withinLink = (token: string, then: string | null | undefined): string | null =>
  then && then.startsWith(`${roomPath(token)}/`) && !then.includes("//") && !then.includes("\\") ? then : null;

/** The gate's address, carrying where to go once it opens. */
export function gateHref(token: string, then?: string | null): string {
  const back = withinLink(token, then);
  return `${roomPath(token)}/gate${back ? `?then=${encodeURIComponent(back)}` : ""}`;
}
