import { afterEach, beforeEach, expect } from "vitest";

/**
 * 5e re-review N1, widened to every integration file: a tick item that throws is skipped and only logged and alerted
 * (`tickItem`), so a broken pass can hide behind a green suite. `int-setup.ts` installs this guard, and every test then
 * fails on any "Cape engine tick:" line logged, or `tick_item_failed` alert raised, while it ran — unless the test names
 * that sweep with `expectTickFailure` because it makes it fail on purpose (5e third review M-4).
 *
 * The database is imported lazily: the setup file runs before the environment's defaults are applied, and the client
 * reads the environment when it is first loaded.
 */
const expected = new Set<string>();
const logged: string[] = [];
let before = new Set<string>();

/** The sweeps this test makes fail on purpose: their log lines and alerts are expected, nothing else's. */
export function expectTickFailure(...sweeps: string[]): void {
  for (const s of sweeps) expected.add(s);
}

async function tickAlerts() {
  const { sql } = await import("@/lib/db/client");
  return sql<{ id: string; payload: Record<string, unknown> }[]>`SELECT id, payload FROM call_events
    WHERE type = 'alert.raised' AND payload->>'kind' = 'tick_item_failed'`;
}

export function installTickGuard(): void {
  // Assigned rather than spied, so a test's own `vi.restoreAllMocks()` does not take the guard away. A test that
  // silences console.error with a spy hides its log lines from the guard, not its alerts.
  const print = console.error;
  console.error = (...args: unknown[]) => {
    const line = args.map(String).join(" ");
    const sweep = /Cape engine tick: (\S+) /.exec(line)?.[1];
    if (sweep !== undefined && !expected.has(sweep)) logged.push(line);
    print.apply(console, args);
  };
  beforeEach(async () => {
    expected.clear();
    logged.length = 0;
    before = new Set((await tickAlerts()).map(a => a.id));
  });
  afterEach(async () => {
    const alerts = (await tickAlerts()).filter(a => !before.has(a.id) && !expected.has(String(a.payload.sweep))).map(a => a.payload);
    expect({ tickErrors: [...logged], alerts }).toEqual({ tickErrors: [], alerts: [] });
  });
}
