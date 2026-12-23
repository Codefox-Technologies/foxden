/**
 * An interpreter change incompatible with a run in flight either ships a run migration or is refused, with
 * the runs listed. The NEW build runs this against the database it would inherit, inside the fence, just
 * before the updater's snapshot (UPDATER_PREDEPLOY_HOOK, scripts/fence-predeploy.ts).
 */

/** A run that has not reached a terminal state, as the engine stored it. */
export interface LiveRun {
  runId: string;
  workspaceId: string;
  automationId: string;
  automationVersion: number;
  /** Its stored state is shaped for this version. */
  interpreterVersion: number;
  state: "running" | "waiting";
}

export interface LiveRunQuery {
  /** Every run in state running or waiting, across workspaces. */
  liveRuns(): Promise<LiveRun[]>;
}

export interface InterpreterSupport {
  current: number;
  /** Committed run migrations, each upgrading stored run state from one version to the next. */
  migrations: ReadonlyArray<{ from: number; to: number }>;
}

export interface Incompatible extends LiveRun { reason: string }

/** Equal, or a chain of migrations reaches it. */
export function canContinue(from: number, support: InterpreterSupport): boolean {
  let v = from;
  const seen = new Set<number>();
  while (v !== support.current) {
    if (seen.has(v)) return false; // A migration cycle is no path
    seen.add(v);
    const step = support.migrations.find((m) => m.from === v && m.to > v);
    if (!step) return false;
    v = step.to;
  }
  return true;
}

export function incompatibleRuns(runs: LiveRun[], support: InterpreterSupport): Incompatible[] {
  return runs
    .filter((r) => !canContinue(r.interpreterVersion, support))
    .map((r) => ({
      ...r,
      reason: r.interpreterVersion > support.current
        ? `started on interpreter ${r.interpreterVersion}, newer than this build's ${support.current}`
        : `started on interpreter ${r.interpreterVersion}; no run migration reaches ${support.current}`,
    }));
}

/** One line per run, the first 20. */
export function report(bad: Incompatible[], support: InterpreterSupport): string {
  if (bad.length === 0) return `ok: every live run can continue on interpreter ${support.current}`;
  const shown = bad.slice(0, 20).map((r) =>
    `run ${r.runId} (automation ${r.automationId} v${r.automationVersion}, ${r.state}, workspace ${r.workspaceId}): ${r.reason}`);
  const more = bad.length > shown.length ? [`… and ${bad.length - shown.length} more`] : [];
  return [
    `refused: ${bad.length} live run(s) cannot continue on interpreter ${support.current}. Cancel them, let them finish, or ship a run migration.`,
    ...shown,
    ...more,
  ].join("\n");
}

export async function predeployCheck(q: LiveRunQuery, support: InterpreterSupport): Promise<{ ok: boolean; report: string }> {
  const bad = incompatibleRuns(await q.liveRuns(), support);
  return { ok: bad.length === 0, report: report(bad, support) };
}
