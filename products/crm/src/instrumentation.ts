/**
 * Reads the settings before the first request, so the first page draws dates in the instance's format and
 * zone.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const [{ db }, { getSettings }] = await Promise.all([import("@/db/client"), import("@/modules/settings/registry")]);
      await getSettings(db);
    } catch {
      // A settings row must never take a page down, nor a database that is not up yet (a build) the server.
    }
    // Fennec's own containers run the worker as a process of its own.
    const { exitOnSignals, workerInServer } = await import("@/worker/in-server-switch");
    if (workerInServer()) (await import("@/worker/in-server")).startWorkerInServer();
    // Next's own signal handling is off and there is no worker to drain: a signal still ends the server.
    else if (process.env.NEXT_MANUAL_SIG_HANDLE) exitOnSignals();
  }
}
