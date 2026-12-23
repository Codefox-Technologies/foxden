import { productAccessFeed } from "@codefox/shared/contracts/feed-runtime.ts";
import { REVOCATION_CURSOR_START } from "@codefox/shared/contracts/revocations.ts";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { LIBRARY_APP_ID } from "@/lib/suite/app";
import { storedCursor, storedFeed } from "./store";

/**
 * The fold lives in the database, not in this process: the app and the collab service read the same one,
 * whichever polled, and a change to it closes the collab sockets of anyone it switched off. It survives a
 * restart, so a deploy never starts from "no fact yet".
 */
const origin = () => (env().CODEFOX_AUTH_ORIGIN && env().CODEFOX_AUTH_FEED_SECRET ? env().CODEFOX_AUTH_ORIGIN! : null);

const feed = productAccessFeed(LIBRARY_APP_ID, env, { store: storedFeed(getDb, origin) });

export const { accessFeedConfigured, enforcementMode, decideAccess, refreshAccessNow, liveGrants, removals } = feed;

export function accessCursor(): Promise<string> {
  const at = origin();
  return at ? storedCursor(getDb(), at) : Promise.resolve(REVOCATION_CURSOR_START);
}

export const refreshAccessIfStale = () => feed.runtime.refreshIfStale();
