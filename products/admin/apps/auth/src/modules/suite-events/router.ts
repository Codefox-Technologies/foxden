import { db } from "@/db/client";
import { pruneExpiredSessions } from "@/modules/sessions/service";
import { moveLegacySuiteFiles, purgeExpiredSuiteFiles } from "@/modules/suite-files/service";
import { configuredProviders } from "@/config/env";
import { loadStoredProviderKeys } from "@/modules/llm/keys";
import { loadSuiteReadiness } from "@/modules/llm/readiness";
import { sweepNotifications } from "@/modules/notifications/service";
import { checkAiGateway, checkSuiteHealth } from "@/modules/notifications/watch";
import { readSetup } from "@/modules/setup/service";
import { deliverDue, purgeSuiteEvents } from "./service";

/**
 * The router's loop, started once per server process by `instrumentation.ts` (like the
 * hosted-names sweep): every few seconds claim what is due and send it; once an hour purge
 * what is past retention, and drop the console's expired sessions and the gateway's expired files with it (and move its files from before migration 0041 into the store). A database that is not up yet is a tick that fails and is tried
 * again. With no subscription there is nothing due, so an unconfigured box does no work.
 *
 * Every ten minutes it also takes the bell's look at the suite (`modules/notifications/watch.ts`): each installed
 * product's setup and its AI readiness, telling console users only when one changes into a problem. The hourly
 * purge sweeps the bell's rows past 30 days.
 */
export const DELIVER_TICK_MS = 5_000;
const PURGE_TICK_MS = 60 * 60_000;
export const WATCH_TICK_MS = 10 * 60_000;

/** One look at the suite for the bell: setup first, then AI readiness for the products that setup found installed. */
export async function watchSuite(): Promise<void> {
  const setup = await readSetup();
  await checkSuiteHealth(db, async () => setup);
  const installed = new Set(setup.map((p) => p.app));
  const configured = configuredProviders(await loadStoredProviderKeys(db).catch(() => undefined));
  await checkAiGateway(db, async () => (await loadSuiteReadiness(db, configured)).filter((row) => installed.has(row.app) && row.app !== "management"));
}

const globalForRouter = globalThis as unknown as { __suiteEventRouter?: { stop: () => void } };

export function startSuiteEventRouter(): () => void {
  if (globalForRouter.__suiteEventRouter) return globalForRouter.__suiteEventRouter.stop;
  let busy = false;
  const deliver = async () => {
    if (busy) return;
    busy = true;
    try {
      await deliverDue(db);
    } catch (error) {
      console.warn(`[suite-events] delivery tick failed: ${String(error).slice(0, 200)}`);
    } finally {
      busy = false;
    }
  };
  const purge = async () => {
    try {
      const n = await purgeSuiteEvents(db);
      if (n > 0) console.info(`[suite-events] purged ${n} events past retention`);
    } catch (error) {
      console.warn(`[suite-events] purge failed: ${String(error).slice(0, 200)}`);
    }
    try {
      await pruneExpiredSessions(db);
    } catch (error) {
      console.warn(`[sessions] prune failed: ${String(error).slice(0, 200)}`);
    }
    try {
      const n = await purgeExpiredSuiteFiles(db);
      if (n > 0) console.info(`[suite-files] purged ${n} expired files`);
    } catch (error) {
      console.warn(`[suite-files] purge failed: ${String(error).slice(0, 200)}`);
    }
    try {
      // Files from before migration 0041 leave their row for the store (Library), a batch an hour.
      const m = await moveLegacySuiteFiles(db);
      if (m.moved > 0 || m.failed > 0) console.info(`[suite-files] moved ${m.moved} files to the store, ${m.failed} failed, ${m.left} left`);
    } catch (error) {
      console.warn(`[suite-files] move failed: ${String(error).slice(0, 200)}`);
    }
    try {
      const n = await sweepNotifications(db);
      if (n > 0) console.info(`[notifications] swept ${n} past retention`);
    } catch (error) {
      console.warn(`[notifications] sweep failed: ${String(error).slice(0, 200)}`);
    }
  };
  let watching = false;
  const watch = async () => {
    if (watching) return;
    watching = true;
    try {
      await watchSuite();
    } catch (error) {
      console.warn(`[notifications] watch failed: ${String(error).slice(0, 200)}`);
    } finally {
      watching = false;
    }
  };
  const d = setInterval(deliver, DELIVER_TICK_MS);
  const w = setInterval(watch, WATCH_TICK_MS);
  w.unref?.();
  const p = setInterval(purge, PURGE_TICK_MS);
  d.unref?.();
  p.unref?.();
  const stop = () => {
    clearInterval(d);
    clearInterval(p);
    clearInterval(w);
    delete globalForRouter.__suiteEventRouter;
  };
  globalForRouter.__suiteEventRouter = { stop };
  return stop;
}
