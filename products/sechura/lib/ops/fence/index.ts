import { createFenceClient, type Admission, type AdmissionGate, type FenceClient } from "@codefox/shared/jobs/drain.ts";
import { env } from "@/lib/config/env";

/**
 * The updater's file barrier (packages/updater/fence.sh) in this process. While a fence is up nothing new
 * is admitted: writes over HTTP, commands outside admitted work, job leases, live dispatch. It is
 * acknowledged only once everything admitted before it has finished. Off unless SECHURA_FENCE_DIR is set.
 */

export class MaintenanceError extends Error {
  readonly status = 503;
  readonly code = "maintenance";
  constructor() {
    super("Sechura is being updated. Nothing was changed; try again in a minute.");
    this.name = "MaintenanceError";
  }
}

/** Seconds a client is told to wait (the fence lasts minutes). */
export const RETRY_AFTER_SECONDS = 30;

interface Holder { client?: FenceClient; started?: Promise<FenceClient | null> }
const g = globalThis as unknown as { __sechuraFence?: Holder };
const holder = (g.__sechuraFence ??= {});

/** Null when the fence is off. */
export function fenceGate(): FenceClient | null {
  return holder.client ?? null;
}

/**
 * Once per process; later calls return the same client. `role` is what the updater's UPDATER_FENCE_EXPECT
 * names: `app` or `worker`.
 */
export function startFence(role: string, dir: string | undefined = env().SECHURA_FENCE_DIR): Promise<FenceClient | null> {
  holder.started ??= (async () => {
    if (!dir) return null;
    const client = createFenceClient({ dir, role });
    // Set before start: from here every admission asks it, and it says "closed" until its first read of the
    // fence.
    holder.client = client;
    await client.start();
    process.once("exit", () => {
      try {
        client.stopSync();
      } catch {
        // Exiting anyway; the heartbeat's TTL retires the member
      }
    });
    return client;
  })();
  return holder.started;
}

/** False when the fence is off. */
export function fenceClosed(): boolean {
  return holder.client?.closed() ?? false;
}

/** Throws MaintenanceError while fenced. Without a fence: just runs it. */
export async function admitOrThrow<T>(fn: () => Promise<T>): Promise<T> {
  const gate = holder.client;
  if (!gate) return fn();
  const r: Admission<T> = await gate.admit(fn);
  if (!r.admitted) throw new MaintenanceError();
  return r.value;
}

/** Created before the fence client is, so it asks at each turn. Without a client it admits. */
export const processGate: AdmissionGate = {
  admit: async <T>(fn: () => Promise<T>): Promise<Admission<T>> =>
    holder.client ? holder.client.admit(fn) : { admitted: true, value: await fn() },
  closed: () => fenceClosed(),
};
