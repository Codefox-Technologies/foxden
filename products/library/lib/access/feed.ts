import { productAccessFeed } from "@codefox/shared/contracts/feed-runtime.ts";
import { REVOCATION_CURSOR_START } from "@codefox/shared/contracts/revocations.ts";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { LIBRARY_APP_ID } from "@/lib/suite/app";
import { storedCursor, storedFeed } from "./store";

/**
 * Library's reader of Foxden Admin's access-change feed: the poller, fold, decision and mode rule are the
 * shared `productAccessFeed`; what is Library's is where the fold lives. It is in the database (`./store.ts`,
 * 0015), not in this process: the app and the collab service read the same one, whichever of them polled, and
 * a change to it closes the collab sockets of anyone it switched off (collab/room.ts). It also survives a
 * restart, so a deploy never starts from "no fact yet".
 */
const origin = () => (env().CODEFOX_AUTH_ORIGIN && env().CODEFOX_AUTH_FEED_SECRET ? env().CODEFOX_AUTH_ORIGIN! : null);

const feed = productAccessFeed(LIBRARY_APP_ID, env, { store: storedFeed(getDb, origin) });

export const { accessFeedConfigured, enforcementMode, decideAccess, refreshAccessNow, liveGrants } = feed;

/** How far the install has folded the feed, whoever folded it (the stored row, not this process's cache). */
export function accessCursor(): Promise<string> {
  const at = origin();
  return at ? storedCursor(getDb(), at) : Promise.resolve(REVOCATION_CURSOR_START);
}

/** The collab service's tick, so a revocation reaches it with nobody using the app. */
export const refreshAccessIfStale = () => feed.runtime.refreshIfStale();
