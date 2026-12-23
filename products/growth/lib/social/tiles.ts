import type { DbOrTx } from "@/lib/db/client";
import { HEAD } from "@/lib/brand/head";
import { APP_SLOTS, appState } from "./clients";
import { NETWORKS } from "./networks";
import { instagramCannotReach } from "./reach";
import { chosenService } from "./service-accounts";
import { reachOf, SERVICES } from "./services";
import { NETWORK_IDS, SERVICE_ONLY_NETWORKS, type NetworkId } from "./networks/types";

export interface ConnectTile {
  network: NetworkId;
  label: string;
  how: string;
  unavailable: string | null;
  scopes?: Array<"profiles" | "pages">;
  service?: boolean;
  own?: boolean;
  /** Unavailable only until its app is set up once. */
  setup?: boolean;
  through?: string;
}

const SETUP = `Needs a one-time setup on Settings, Connections, by a person who can manage ${HEAD.name}.`;
const NO_SERVICE = `Needs the company's posting service: a person who can manage ${HEAD.name} chooses one on Settings, Connections.`;

export async function connectTiles(dbx: DbOrTx): Promise<ConnectTile[]> {
  const tile = (network: NetworkId, how: string, unavailable: string | null): ConnectTile => ({ network, label: NETWORKS[network].label, how, unavailable, ...(unavailable === SETUP ? { setup: true } : {}) });
  const [profiles, pages, meta, chosen, unreachable] = await Promise.all([appState(dbx, APP_SLOTS.linkedinProfiles), appState(dbx, APP_SLOTS.linkedinPages), appState(dbx, APP_SLOTS.meta), chosenService(dbx), instagramCannotReach()]);
  const linkedin = profiles.set || pages.set;
  const through = (n: NetworkId) => (chosen && reachOf(chosen.id, n) ? `Through ${SERVICES[chosen.id].name}: add the account connected there.` : null);
  const via = (n: NetworkId, own: boolean, how: string) => (own ? how : (through(n) ?? how));
  const has = (n: NetworkId) => !!chosen && !!reachOf(chosen.id, n);
  const direct: ConnectTile[] = [
    tile("bluesky", "Your handle and an app password.", null),
    tile("mastodon", "Your server's address, then sign in there.", null),
    {
      ...tile("linkedin", via("linkedin", linkedin, profiles.set && pages.set ? "Sign in with LinkedIn: your profile, or the company's pages." : pages.set ? "Sign in with LinkedIn, then choose the company's pages." : "Sign in with LinkedIn: your profile."), linkedin || has("linkedin") ? null : SETUP),
      scopes: [...(profiles.set ? (["profiles"] as const) : []), ...(pages.set ? (["pages"] as const) : [])],
      service: has("linkedin"),
    },
    { ...tile("facebook", via("facebook", meta.set, "Sign in with Facebook, then choose the company's Pages."), meta.set || has("facebook") ? null : SETUP), service: has("facebook"), own: meta.set },
    {
      ...tile("instagram", unreachable && !has("instagram") ? unreachable : via("instagram", meta.set, "Through the Facebook Page it is linked to: sign in with Facebook, then choose it."), meta.set || has("instagram") ? null : SETUP),
      service: has("instagram"),
      own: meta.set,
    },
  ];
  const services = NETWORK_IDS.filter((n) => SERVICE_ONLY_NETWORKS.includes(n)).map((n) => {
    const reach = chosen ? reachOf(chosen.id, n) : null;
    const why = !chosen ? NO_SERVICE : !reach ? `${SERVICES[chosen.id].name} does not reach ${NETWORKS[n].label}.` : (reach.gap ?? null);
    return { ...tile(n, through(n) ?? `Through the company's posting service.`, why), service: !why };
  });
  const name = chosen ? SERVICES[chosen.id].name : undefined;
  return [...direct, ...services].map((t) => (name ? { ...t, through: name } : t));
}
