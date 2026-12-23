import { runEvery } from "@codefox/shared/jobs/every.ts";
import { db } from "@/db/client";
import { hostedNamesPorts } from "./instance";
import { expireHostedNames } from "./service";

/**
 * A loop, not a sweep on each request: a dead box sends nothing, so a quiet service would leave its name on a
 * recycled IP for ever. It reads the config on every tick.
 */

/** An hour is noise against a seven-day lease. */
const SWEEP_MS = 60 * 60_000;
const FIRST_SWEEP_MS = 60_000;

const globalForSweep = globalThis as unknown as { __hostedNamesSweep?: { stop: () => void } };

async function sweepOnce(): Promise<void> {
  const ports = hostedNamesPorts();
  if (!ports) return;
  const { expired, failed } = await expireHostedNames(db, ports);
  if (expired.length > 0 || failed.length > 0) {
    console.info(`[hosted-names] lease sweep: expired=${expired.length} dns_failed=${failed.length}`);
  }
}

/** A second call (a hot reload) returns the running one's stop. */
export function startHostedNamesSweep(): () => void {
  if (globalForSweep.__hostedNamesSweep) return globalForSweep.__hostedNamesSweep.stop;
  const loop = runEvery(sweepOnce, { everyMs: SWEEP_MS, unref: true, onError: (error) => console.warn(`[hosted-names] lease sweep failed: ${String(error).slice(0, 200)}`) });
  const first = setTimeout(() => void loop.runNow(), FIRST_SWEEP_MS);
  first.unref?.();
  const stop = () => {
    clearTimeout(first);
    void loop.stop();
    delete globalForSweep.__hostedNamesSweep;
  };
  globalForSweep.__hostedNamesSweep = { stop };
  return stop;
}
