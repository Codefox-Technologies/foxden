import { sql } from "drizzle-orm";
import { pgClient } from "@/lib/db/client";
import { one, withReadSnapshot } from "@/lib/db/tx";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import { rememberedFold } from "@codefox/shared/contracts/access-fold.ts";
import { productAccessFeed } from "@codefox/shared/contracts/feed-runtime.ts";
import { env } from "@/lib/config/env";

const make = () => productAccessFeed("sechura", env, { memory: rememberedFold(pgClient) });
let feed = make();

export const accessFeedConfigured = () => feed.accessFeedConfigured();
export const enforcementMode = () => feed.enforcementMode();
export const decideAccess = (id: string) => feed.decideAccess(id);
export const liveGrants = () => feed.liveGrants();
export const removals = () => feed.removals();
export const refreshAccessNow = () => feed.refreshAccessNow();
export const accessCursor = () => feed.accessCursor();

/** A narrower grant never runs with an existing member's workspace access. */
export async function guestConflict(id: string, kind?: string): Promise<boolean> {
  if (kind === "guest" || enforcementMode() !== "enforce" || (await liveGrants()).get(id)?.role !== "guest") return false;
  if (kind) return true;
  // Stream rechecks hold only the principal id.
  return withReadSnapshot(async (tx) => !(await one(tx, sql`SELECT 1 FROM principal WHERE id = ${id} AND kind = 'guest'`)));
}

/** Logs the decision, and says whether this principal may in. */
export async function admittedByFeed(principalId: string, kind?: string): Promise<boolean> {
  return logAccessDecision(principalId, await feed.decideAccess(principalId)) && !(await guestConflict(principalId, kind));
}

/**
 * For a long-lived connection that was admitted once when it opened. Not logged: the re-check runs every
 * few seconds. A decision that fails denies nobody, so the caller's own session and grant checks must
 * always run.
 */
export async function deniedByFeed(principalIds: Iterable<string>): Promise<Set<string>> {
  const denied = new Set<string>();
  for (const id of new Set(principalIds)) {
    const decision = await feed.decideAccess(id).catch(() => null);
    if ((decision && !decision.allow) || await guestConflict(id)) denied.add(id);
  }
  return denied;
}

export function resetAccessFeedForTests(): void {
  const bag = globalThis as unknown as { __codefoxAccess?: Record<string, unknown> };
  if (bag.__codefoxAccess) delete bag.__codefoxAccess.sechura;
  feed = make();
}
