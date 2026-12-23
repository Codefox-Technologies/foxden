/**
 * The `collab` container's command: `node --import tsx collab/server.ts`.
 * - `COLLAB_PORT`: default 3481.
 * - `COLLAB_APP_HEALTH_URL`: when set, editors are served only once the app reports this build's commit,
 * so a build about to be rolled back never tells an editor "Saved".
 * This process folds Admin's access feed too, so a revocation reaches open sockets even with nobody using
 * the app. Its tick also decides again for every connection, which catches an expired grant and a missed
 * notice.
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

const hooks = createSessionHooks(getDb());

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
