import { eq, sql as query } from "drizzle-orm";
import { db, sql, type Tx } from "@/lib/db/client";
import { engineLeases } from "@/lib/db/schema/executor";
import { interactions } from "@/lib/db/schema/engine";
import { providerSelection } from "@/lib/db/schema/provider";
import { driverConfig, driverPinned, setSavedDriver } from "@/lib/driver/config";
import type { DriverId } from "@/lib/driver/types";

export async function refreshDriver() {
  // Both processes boot here. Removing the pin should unlock Settings without
  // changing the phones, even if a different provider was selected before.
  if (driverPinned()) {
    const { id } = driverConfig();
    await sql`
      WITH saved AS (
        INSERT INTO provider_selection (driver) VALUES (${id})
        ON CONFLICT (id) DO UPDATE SET driver = excluded.driver, previous_driver = NULL
        WHERE provider_selection.driver IS DISTINCT FROM excluded.driver
           OR provider_selection.previous_driver IS NOT NULL
        RETURNING id
      )
      SELECT pg_notify('cape_provider_changed', '') FROM saved`;
    setSavedDriver(id);
    return;
  }
  const [row] = await db.select().from(providerSelection);
  setSavedDriver(row?.driver ?? null);
}

/** Subscribe before reading so a commit during startup cannot be missed.
 * Read the row again on reconnect. A notification never supplies the value. */
export async function watchDriver() {
  let listening = false;
  let retry: NodeJS.Timeout | undefined;
  let queue = Promise.resolve();
  function refresh() {
    queue = queue.then(refreshDriver).catch(retryLater);
    return queue;
  }
  function retryLater() {
    if (retry) return;
    console.error("Cape could not refresh the phone provider. Retrying in 5 seconds.");
    retry = setTimeout(() => {
      retry = undefined;
      void start();
    }, 5000).unref();
  }
  async function start() {
    if (!driverPinned() && !listening) {
      try {
        await sql.listen("cape_provider_changed", refresh, () => {
          // postgres.js also calls this on the first successful LISTEN.
          if (listening) void refresh();
          listening = true;
        });
        listening = true;
      } catch {
        retryLater();
        return;
      }
    }
    await refresh();
  }
  await start();
}

export async function lockForSwitch(tx: Tx, recovering = false) {
  const [engine] = await tx.select().from(engineLeases).where(eq(engineLeases.state, "active")).for("update");
  if (!engine && !recovering) return "engine_unavailable";
  const [call] = await tx.select({ id: interactions.id }).from(interactions).where(eq(interactions.state, "live")).limit(1);
  if (call) return "call_in_progress";
  return null;
}

export async function requestDriver(tx: Tx, driver: DriverId, previousDriver: DriverId) {
  const change = { driver, previousDriver, switchingSince: query`clock_timestamp()` };
  await tx.insert(providerSelection).values(change).onConflictDoUpdate({ target: providerSelection.id, set: change });
  await tx.execute(query`SELECT pg_notify('cape_provider_changed', '')`);
}

/** The engine never changes driver in place. The normal stop drains all its
 * work, then the supervisor starts a new process on the new snapshot. */
export async function needsRebind(driver: DriverId, generation: number | null, dispatchOpen = false) {
  const [row] = await sql<{ driver: DriverId | null; generation: number | null; pending: boolean }[]>`
    SELECT (SELECT driver FROM provider_selection) AS driver,
           EXISTS(SELECT 1 FROM provider_selection WHERE switching_since IS NOT NULL) AS pending,
           (SELECT config_generation FROM provider_accounts) AS generation`;
  if (!driverPinned() && (row.driver ?? "twilio") !== driver) return true;
  if (generation === null || generation === row.generation || row.generation === null) {
    if (dispatchOpen && row.pending) await acknowledgeDriver(driver);
    return false;
  }
  // A changed key waits until the current call finishes. Fence new calls
  // under the same lease lock as a provider change.
  return db.transaction(async tx => {
    if (await lockForSwitch(tx)) return false;
    const [choice] = await tx.select().from(providerSelection).for("update");
    if (choice?.switchingSince) return true;
    const change = { switchingSince: query`clock_timestamp()` };
    await tx.insert(providerSelection).values(change).onConflictDoUpdate({ target: providerSelection.id, set: change });
    return true;
  });
}

export async function acknowledgeDriver(driver: DriverId) {
  await sql`UPDATE provider_selection SET switching_since = NULL, previous_driver = NULL
    WHERE switching_since IS NOT NULL AND (${driverPinned()} OR coalesce(driver, 'twilio') = ${driver})`;
}
