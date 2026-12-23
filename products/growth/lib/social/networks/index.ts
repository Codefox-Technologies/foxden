import { bluesky } from "./bluesky";
import { facebook } from "./facebook";
import { googleBusiness } from "./google-business";
import { instagram } from "./instagram";
import { linkedin } from "./linkedin";
import { mastodon } from "./mastodon";
import { discord, slack, telegram } from "./messaging";
import { other } from "./other";
import { pinterest } from "./pinterest";
import { reddit } from "./reddit";
import { threads } from "./threads";
import { tiktok } from "./tiktok";
import type { NetworkFile, NetworkId } from "./types";
import { x } from "./x";
import { youtube } from "./youtube";

/** Client-safe. A network's API is its `*.server.ts` file; those reached only through a posting service have none. */
export const NETWORKS: Readonly<Record<NetworkId, NetworkFile>> = { bluesky, mastodon, linkedin, facebook, instagram, threads, x, tiktok, youtube, pinterest, google_business: googleBusiness, reddit, telegram, discord, slack, other };

export const networkOf = (id: string): NetworkFile | null => (id in NETWORKS ? NETWORKS[id as NetworkId] : null);
