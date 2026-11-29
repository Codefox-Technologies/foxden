import type { AppId } from "@codefox/shared/contracts/events.ts";
import { CONSOLE_APPS } from "@/lib/console-apps";

/**
 * What the connections page says a person's `codefox` connection reaches, from
 * the gateway's own answer (`resolveReach` in `src/suite-mcp/reach.ts`), so the
 * page and the gateway can never disagree. Ordered and named as the suite's app
 * list (`SUITE_APPS`). A product the person holds no grant for is left out; one
 * they hold but the gateway cannot reach yet is `waiting`, with the reason.
 */

export interface ConnectionApp {
  app: AppId;
  name: string;
  tagline: string;
}

export interface WaitingApp extends ConnectionApp {
  reason: "not_linked" | "not_configured";
}

export interface ReachInput {
  upstreams: ReadonlyArray<{ app: AppId }>;
  skipped: ReadonlyArray<{ app: AppId; reason: string }>;
  /** Admin's console tools are served in-process to a `management` holder. */
  managementRole: string | null;
}

export function connectionApps(reach: ReachInput): { reached: ConnectionApp[]; waiting: WaitingApp[] } {
  const reachedIds = new Set(reach.upstreams.map((u) => u.app));
  if (reach.managementRole) reachedIds.add("management");
  const reached: ConnectionApp[] = [];
  const waiting: WaitingApp[] = [];
  for (const app of CONSOLE_APPS) {
    const row = { app: app.id, name: app.name, tagline: app.tagline };
    if (reachedIds.has(app.id)) {
      reached.push(row);
      continue;
    }
    const skip = reach.skipped.find((s) => s.app === app.id);
    if (skip?.reason === "not_linked" || skip?.reason === "not_configured") waiting.push({ ...row, reason: skip.reason });
  }
  return { reached, waiting };
}
