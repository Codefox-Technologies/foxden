/**
 * This service's only background work. Each loop is started on its own, so one failing to load never stops the
 * others. Node runtime only, never during `next build` (its placeholder env has no database) and never under a
 * test runner.
 * Each loop reads its kill switch on every tick, and a database that is not up yet is a tick that is tried
 * again.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build" || process.env.NODE_ENV === "test") return;
  try {
    const { startScheduler } = await import("@/suite-mcp/scheduler");
    startScheduler();
  } catch (error) {
    console.warn(`[suite-mcp] scheduler did not start: ${String(error).slice(0, 200)}`);
  }
  try {
    const { startHostedNamesSweep } = await import("@/modules/hosted-names/sweep");
    startHostedNamesSweep();
  } catch (error) {
    console.warn(`[hosted-names] lease sweep did not start: ${String(error).slice(0, 200)}`);
  }
  try {
    const { startSuiteEventRouter } = await import("@/modules/suite-events/router");
    startSuiteEventRouter();
  } catch (error) {
    console.warn(`[suite-events] router did not start: ${String(error).slice(0, 200)}`);
  }
  try {
    const { startProductActivityLoop } = await import("@/modules/product-activity/loop");
    startProductActivityLoop();
  } catch (error) {
    console.warn(`[product-activity] reader did not start: ${String(error).slice(0, 200)}`);
  }
}
