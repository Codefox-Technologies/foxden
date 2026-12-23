import vm from "node:vm";

export class TookTooLong extends Error {}

/**
 * For reading what an outsider wrote: a pattern can take hours on a page made to be slow, and nothing else
 * in this process runs meanwhile. A size limit does not mend that. This stops a pattern half way, which no
 * timer can.
 */
export function within<T>(ms: number, read: () => T): T {
  try {
    return vm.runInNewContext("read()", { read }, { timeout: ms }) as T;
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") throw new TookTooLong(`stopped after ${ms} ms`);
    throw error;
  }
}
