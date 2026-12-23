import { ACTIVITY_PRODUCTS } from "@codefox/shared/contracts/activity.ts";
import { runEvery } from "@codefox/shared/jobs/every.ts";
import { db } from "@/db/client";
import { consoleLinks } from "@/lib/console-apps";
import { isMirroredApp } from "@/modules/mirror/service";
import { readProductActivity } from "./service";

/**
 * One product after another; a look that fails is tried again on the next tick. `ACTIVITY_READER_DISABLED=1`
 * stops it without a deploy.
 */
const EVERY_MS = 60_000;

const globalForLoop = globalThis as unknown as { __productActivityLoop?: { stop: () => void } };

export function startProductActivityLoop(): () => void {
  if (globalForLoop.__productActivityLoop) return globalForLoop.__productActivityLoop.stop;
  const loop = runEvery(
    async () => {
      if (process.env.ACTIVITY_READER_DISABLED === "1") return;
      // Only declared deployments (a hostname default is not an install) that keep a log: one with no route answers
      // its sign-in page, not "nothing".
      for (const link of consoleLinks(process.env)) {
        if (link.current || !isMirroredApp(link.id) || !(ACTIVITY_PRODUCTS as readonly string[]).includes(link.id)) continue;
        const look = await readProductActivity(db, link.id);
        if ("error" in look) console.warn(`[product-activity] ${look.app}: ${look.error}`);
      }
    },
    { everyMs: EVERY_MS, immediately: true, unref: true, onError: (error) => console.warn(`[product-activity] look failed: ${String(error).slice(0, 200)}`) },
  );
  const stop = () => {
    void loop.stop();
    delete globalForLoop.__productActivityLoop;
  };
  globalForLoop.__productActivityLoop = { stop };
  return stop;
}
