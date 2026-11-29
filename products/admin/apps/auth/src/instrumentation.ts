/**
 * Runs once as each server process starts: starts the scheduled-call loop for
 * the `foxden` gateway (`src/suite-mcp/scheduler.ts`) and the hosted names'
 * lease sweep (`src/modules/hosted-names/sweep.ts`), and the suite event router
 * (`src/modules/suite-events/router.ts`) and the reader of each product's activity log
 * (`src/modules/product-activity/loop.ts`), this service's only background work.
 * Each is started on its own, so one failing to load never stops the others. Node runtime only, never during `next build` (whose
 * placeholder env has no database), and never under a test runner.
 *
 * Starting it is not running anything: the loop reads the kill switch
 * (`SUITE_MCP_SCHEDULER_DISABLED`, or `MCP_DISABLED`) on every tick, and a
 * database that is not up yet is a tick that fails and is tried again.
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
