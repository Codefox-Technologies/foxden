import { afterEach, beforeEach, expect } from "vitest";

/**
 * A tick item that throws is skipped and only logged, so a broken pass can hide behind a green suite. Every test
 * fails on one unless it names that sweep with `expectTickFailure`. The database is imported lazily: the setup file
 * runs before the environment's defaults are applied.
 */
const expected = new Set<string>();
const logged: string[] = [];
let before = new Set<string>();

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
