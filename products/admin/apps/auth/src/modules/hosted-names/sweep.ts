import { db } from "@/db/client";
import { hostedNamesPorts } from "./instance";
import { expireHostedNames } from "./service";

/**
 * The lease's other half (contract §5): an in-process loop, started once per
 * server process by `instrumentation.ts`, that releases every live name whose
 * box stopped renewing it.
 *
 * Why a loop and not a sweep on each request: the name that must go is the
 * one whose box is gone, and a gone box sends nothing. A sweep that waited
 * for traffic would leave a quiet service's dead names pointing at recycled
 * IPs forever; this one bounds it at the lease plus one interval. It reads
 * the config on every tick, so an unconfigured service does nothing.
 */

/** Once an hour: against a seven-day lease, an hour is noise, and each sweep is at most `EXPIRE_BATCH` DNS calls. */
export const SWEEP_MS = 60 * 60_000;
const FIRST_SWEEP_MS = 60_000;

const globalForSweep = globalThis as unknown as { __hostedNamesSweep?: { stop: () => void } };

export async function sweepOnce(): Promise<void> {
  const ports = hostedNamesPorts();
  if (!ports) return;
  const { expired, failed } = await expireHostedNames(db, ports);
  if (expired.length > 0 || failed.length > 0) {
    console.info(`[hosted-names] lease sweep: expired=${expired.length} dns_failed=${failed.length}`);
  }
}

/** Start the loop, once per process; a second call (Next dev's hot reload) returns the running one's stop. */
export function startHostedNamesSweep(): () => void {
  if (globalForSweep.__hostedNamesSweep) return globalForSweep.__hostedNamesSweep.stop;
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      await sweepOnce();
    } catch (error) {
      console.warn(`[hosted-names] lease sweep failed: ${String(error).slice(0, 200)}`);
    } finally {
      busy = false;
    }
  };
  const first = setTimeout(run, FIRST_SWEEP_MS);
  const timer = setInterval(run, SWEEP_MS);
  first.unref?.();
  timer.unref?.();
  const stop = () => {
    clearTimeout(first);
    clearInterval(timer);
    delete globalForSweep.__hostedNamesSweep;
  };
  globalForSweep.__hostedNamesSweep = { stop };
  return stop;
}
