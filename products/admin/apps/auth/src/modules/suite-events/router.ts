import { db } from "@/db/client";
import { runEvery } from "@codefox/shared/jobs/every.ts";
import { pruneExpiredSessions } from "@/modules/sessions/service";
import { moveLegacySuiteFiles, purgeExpiredSuiteFiles } from "@/modules/suite-files/service";
import { configuredProviders } from "@/config/env";
import { KEPT_SWEEP_MINUTES, purgeKeptAnswers } from "@/modules/llm/kept-answers";
import { purgeSuiteSessionsSeen } from "@/modules/suite-read/presence";
import { pruneIdempotency } from "@codefox/shared/http/idempotency.ts";
import { idempotencyStore } from "@/lib/api-idempotency";
import { purgeWaitingCalls } from "@/modules/suite-waiting/service";
import { loadStoredProviderKeys } from "@/modules/llm/keys";
import { loadSuiteReadiness } from "@/modules/llm/readiness";
import { sweepNotifications } from "@/modules/notifications/service";
import { checkAiGateway, checkSuiteHealth } from "@/modules/notifications/watch";
import { readSetup } from "@/modules/setup/service";
import { deliverDue, purgeSuiteEvents } from "./service";

/**
 * Started once per server process by `instrumentation.ts`. Beside deliveries it runs the hourly purges, the
 * bell's look at the suite every ten minutes and the sweep of kept answers every five, so none is held past 30
 * minutes. A database that is not up yet is a tick that is tried again.
 */
const DELIVER_TICK_MS = 5_000;
const PURGE_TICK_MS = 60 * 60_000;
const WATCH_TICK_MS = 10 * 60_000;
export const KEPT_SWEEP_TICK_MS = KEPT_SWEEP_MINUTES * 60_000;

export async function sweepKeptAnswers(): Promise<void> {
  try {
    const n = await purgeKeptAnswers(db);
    if (n > 0) console.info(`[llm-gateway] swept ${n} kept answers past their time`);
  } catch (error) {
    console.warn(`[llm-gateway] kept answers sweep failed: ${String(error).slice(0, 200)}`);
  }
}

/** Setup first, then AI readiness for the products that setup found installed. */
async function watchSuite(): Promise<void> {
  const setup = await readSetup();
  await checkSuiteHealth(db, async () => setup);
  const installed = new Set(setup.map((p) => p.app));
  const configured = configuredProviders(await loadStoredProviderKeys(db).catch(() => undefined));
  await checkAiGateway(db, async () => (await loadSuiteReadiness(db, configured)).filter((row) => installed.has(row.app) && row.app !== "management"));
}

const globalForRouter = globalThis as unknown as { __suiteEventRouter?: { stop: () => void } };

export function startSuiteEventRouter(): () => void {
  if (globalForRouter.__suiteEventRouter) return globalForRouter.__suiteEventRouter.stop;
  const deliver = runEvery(() => deliverDue(db), { everyMs: DELIVER_TICK_MS, unref: true, onError: (error) => console.warn(`[suite-events] delivery tick failed: ${String(error).slice(0, 200)}`) });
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
      await purgeSuiteSessionsSeen(db);
    } catch (error) {
      console.warn(`[suite-read] seen sessions sweep failed: ${String(error).slice(0, 200)}`);
    }
    try {
      await pruneIdempotency(idempotencyStore);
    } catch (error) {
      console.warn(`[api] idempotency prune failed: ${String(error).slice(0, 200)}`);
    }
    try {
      await purgeWaitingCalls(db);
    } catch (error) {
      console.warn(`[suite-waiting] purge failed: ${String(error).slice(0, 200)}`);
    }
    try {
      const n = await purgeExpiredSuiteFiles(db);
      if (n > 0) console.info(`[suite-files] purged ${n} expired files`);
    } catch (error) {
      console.warn(`[suite-files] purge failed: ${String(error).slice(0, 200)}`);
    }
    try {
      // Old files leave their row for the store (Library), a batch an hour.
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
  const watch = runEvery(watchSuite, { everyMs: WATCH_TICK_MS, unref: true, onError: (error) => console.warn(`[notifications] watch failed: ${String(error).slice(0, 200)}`) });
  // The hourly purge and the kept-answers sweep are not single-flight: each catches its own failure.
  const p = setInterval(purge, PURGE_TICK_MS);
  const k = setInterval(sweepKeptAnswers, KEPT_SWEEP_TICK_MS);
  p.unref?.();
  k.unref?.();
  const stop = () => {
    void deliver.stop();
    void watch.stop();
    clearInterval(p);
    clearInterval(k);
    delete globalForRouter.__suiteEventRouter;
  };
  globalForRouter.__suiteEventRouter = { stop };
  return stop;
}
