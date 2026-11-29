/**
 * The collab service's process (design §15.1): `node --import tsx collab/server.ts`, the `collab` container's
 * command. It reads, beside the app's own environment (DATABASE_URL, APP_SECRET, GIT_SHA):
 *
 * - `COLLAB_PORT`: where it listens (default 3481);
 * - `COLLAB_APP_HEALTH_URL`: the app's health endpoint. When set, editors are served only once it
 *   reports this build's commit, so nothing is acknowledged before the new build is healthy (§15.2):
 *   a build the updater is about to roll back never tells an editor "Saved".
 *
 * With Foxden Admin's access feed set (`CODEFOX_AUTH_ORIGIN`, `CODEFOX_AUTH_FEED_SECRET`,
 * `ACCESS_ENFORCEMENT`), Admin's decision is made here as the app makes it (lib/access/feed.ts, the
 * fold the app and this service share in the database), as each connection joins and whenever the
 * fold changes. This process folds the feed too, on the runtime's interval, so a revocation reaches
 * open sockets even with nobody using the app. That tick also decides again for every connection, in
 * every enforcement mode: a grant that expires is seen without a change to the feed, and so is a change
 * to the page's own access whose notice was missed (a space archived or deleted, 0095).
 *
 * SIGTERM (what `docker compose stop` sends, and the updater's stop-first) drains: see
 * `CollabService.drain`.
 */
import { z } from "zod/v3";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import { ACCESS_REFRESH_INTERVAL_MS } from "@codefox/shared/contracts/feed-runtime.ts";
import { decideAccess, enforcementMode, refreshAccessIfStale } from "@/lib/access/feed";
import { env } from "@/lib/config/env";
import { closeDb, getDb, pgClient } from "@/lib/db/client";
import { createSessionHooks } from "@/lib/write/session";
import { createCollabService } from "./service";

const own = z
  .object({
    COLLAB_PORT: z.coerce.number().int().min(1).max(65535).default(3481),
    COLLAB_APP_HEALTH_URL: z.string().url().optional(),
  })
  .parse({ COLLAB_PORT: process.env.COLLAB_PORT || undefined, COLLAB_APP_HEALTH_URL: process.env.COLLAB_APP_HEALTH_URL || undefined });
const { APP_SECRET, GIT_SHA } = env();
if (own.COLLAB_APP_HEALTH_URL && !GIT_SHA) throw new Error("COLLAB_APP_HEALTH_URL needs GIT_SHA: the commit the app must report");

// The write path's hooks (lib/write/session.ts): sessions move the page state machine (§6.6), a
// session's end cuts a version, and every client edit is appended through `appendEdit`.
const hooks = createSessionHooks(getDb());

// The sweep (sweep.ts) runs at start and every minute: a page a killed process left live is ended
// once nobody has written to it for the idle period.
const service = createCollabService({
  db: getDb(),
  listener: pgClient(),
  hooks,
  access: async (userId) => logAccessDecision(userId, await decideAccess(userId)),
  secret: APP_SECRET,
  version: GIT_SHA ?? null,
  sweepEveryMs: 60_000,
});
// Every open connection is decided again on this tick, whatever the enforcement mode: the notices (0014, 0095) are
// the fast path, and this is what closes a connection whose notice was missed (a space archived or deleted, a member
// removed). Admin's access feed is folded first where it is read at all, and its failure never skips the recheck.
const accessTick = setInterval(() => {
  void (enforcementMode() === "off" ? Promise.resolve() : refreshAccessIfStale())
    .catch((err) => console.error("collab: folding Admin's access feed failed", err))
    .then(() => service.recheckAccess());
}, ACCESS_REFRESH_INTERVAL_MS);
let stopping = false;

async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  clearInterval(accessTick);
  console.log("collab: draining");
  await service.drain();
  await closeDb();
  process.exit(0);
}

// No top-level await: tsx runs this as CommonJS (the package is not "type": "module").
async function main(): Promise<void> {
  const port = await service.listen(own.COLLAB_PORT);
  console.log(`collab: listening on ${port}`);
  process.on("SIGTERM", () => void stop());
  process.on("SIGINT", () => void stop());
  if (own.COLLAB_APP_HEALTH_URL) {
    console.log(`collab: waiting for the app to report ${GIT_SHA}`);
    while (!stopping && !(await appReports(own.COLLAB_APP_HEALTH_URL, GIT_SHA!))) await new Promise((r) => setTimeout(r, 1000));
  }
  if (stopping) return;
  service.serve();
  console.log("collab: serving");
}

async function appReports(url: string, version: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    return res.ok && ((await res.json()) as { version?: unknown }).version === version;
  } catch {
    return false;
  }
}

main().catch((err) => {
  console.error("collab: failed to start", err);
  process.exit(1);
});
