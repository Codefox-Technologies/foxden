import { ACTIVITY_PRODUCTS } from "@codefox/shared/contracts/activity.ts";
import { db } from "@/db/client";
import { consoleLinks } from "@/lib/console-apps";
import { isMirroredApp } from "@/modules/mirror/service";
import { readProductActivity } from "./service";

/**
 * Admin's look at each installed product's activity log, once a minute, one product after another. Started once
 * per server process (`src/instrumentation.ts`); a look that fails is recorded beside that product's position and
 * tried again on the next tick. `ACTIVITY_READER_DISABLED=1` stops it without a deploy.
 */
const EVERY_MS = 60_000;

const globalForLoop = globalThis as unknown as { __productActivityLoop?: { stop: () => void } };

export function startProductActivityLoop(): () => void {
  if (globalForLoop.__productActivityLoop) return globalForLoop.__productActivityLoop.stop;
  let busy = false;
  const tick = async () => {
    if (busy || process.env.ACTIVITY_READER_DISABLED === "1") return;
    busy = true;
    try {
      // Only declared deployments are asked, as the dashboard does (a hostname default is not an install), and only
      // the products that keep a log: one with no route answers its sign-in page, not "nothing".
      for (const link of consoleLinks(process.env)) {
        if (link.current || !isMirroredApp(link.id) || !(ACTIVITY_PRODUCTS as readonly string[]).includes(link.id)) continue;
        const look = await readProductActivity(db, link.id);
        if ("error" in look) console.warn(`[product-activity] ${look.app}: ${look.error}`);
      }
    } catch (error) {
      console.warn(`[product-activity] look failed: ${String(error).slice(0, 200)}`);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), EVERY_MS);
  timer.unref?.();
  void tick();
  const stop = () => {
    clearInterval(timer);
    delete globalForLoop.__productActivityLoop;
  };
  globalForLoop.__productActivityLoop = { stop };
  return stop;
}
