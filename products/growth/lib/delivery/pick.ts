import type { DbOrTx } from "@/lib/db/client";
import { UNCHECKED_RECIPIENTS } from "@/lib/mail/words";
import { statusOn } from "./domains";
import type { Route } from "./routes";

/**
 * The fallback takes a send only when the sender's domain passes there, or the send is to 100 people or fewer (a
 * journey's email only where it passes). A main the provider stopped (reputation) moves nothing anywhere.
 */
export interface Picked {
  route: Route | null;
  /** The service a refusal of `route` may move the rest to (the fallback, when it could take this send), or null. */
  alternate: Route | null;
  /** Why nothing can go, for the campaign's pause, or null. */
  why: string | null;
  alternateWhy: string | null;
}

export function cannotWords(r: Route): string {
  if (r.state === "refused") return `${r.name} stopped your account${r.stateWords ? ` ("${r.stateWords}")` : ""}: nothing moved to another service`;
  if (r.state === "unreadable") return `${r.name}'s key no longer opens on this server`;
  switch (r.restCause) {
    case "key":
      return `${r.name} refused its key`;
    case "capacity":
      return `${r.name} has used up its quota for now`;
    case "setup":
      return `${r.name} is not set up for this mail`;
    default:
      return `${r.name} could not be reached`;
  }
}

export async function pickRoute(
  dbx: DbOrTx,
  routes: Route[],
  send: {
    domains: Array<{ domainId: string; domain: string }>;
    recipients: number;
    journey: boolean;
  },
): Promise<Picked> {
  const main = routes.find((r) => r.use === "main") ?? null;
  const fallback = routes.find((r) => r.use === "fallback") ?? null;
  // Null when it may carry every one.
  let barred: string | null = null;
  const fallbackMay = async () => {
    if (!fallback?.usable || fallback.state === "refused") return false;
    if (!send.journey && send.recipients <= UNCHECKED_RECIPIENTS) return true;
    for (const d of send.domains) {
      if ((await statusOn(dbx, d.domainId, fallback.serviceId)) !== "passing") {
        barred = d.domain;
        return false;
      }
    }
    return true;
  };
  const noMove = () => (!fallback ? "no fallback is set" : !fallback.usable ? cannotWords(fallback) : `${barred ?? send.domains[0]?.domain} does not pass on ${fallback.name}`);
  // Tried again (a person resumed after looking): if it still refuses, it pauses again, and nothing moves from it to
  // the fallback.
  if (main?.usable && main.state === "refused") return { route: main, alternate: null, why: null, alternateWhy: null };
  if (main?.usable) {
    const may = await fallbackMay();
    // With no fallback at all, a refusal pauses in the provider's own words.
    return { route: main, alternate: may ? fallback : null, why: null, alternateWhy: may || !fallback ? null : noMove() };
  }
  if (await fallbackMay()) return { route: fallback, alternate: null, why: null, alternateWhy: null };
  if (!main) return { route: null, alternate: null, why: null, alternateWhy: null };
  return { route: null, alternate: null, why: `${cannotWords(main)}, and ${noMove()}`, alternateWhy: null };
}
