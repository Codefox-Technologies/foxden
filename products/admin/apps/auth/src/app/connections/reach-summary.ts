import type { AppId } from "@codefox/shared/contracts/events.ts";
import { consoleApps } from "@/lib/console-apps";

/**
 * From the gateway's own answer (`resolveReach` in `src/suite-mcp/reach.ts`), so the page and the gateway
 * never disagree. A product the person holds no grant for is left out; one held but not reachable yet is
 * `waiting`, with the reason.
 */

interface ConnectionApp {
  app: AppId;
  name: string;
  tagline: string;
}

interface WaitingApp extends ConnectionApp {
  reason: "not_linked" | "not_configured";
}

interface ReachInput {
  upstreams: ReadonlyArray<{ app: AppId }>;
  skipped: ReadonlyArray<{ app: AppId; reason: string }>;
  managementRole: string | null;
}

export function connectionApps(reach: ReachInput): { reached: ConnectionApp[]; waiting: WaitingApp[] } {
  const reachedIds = new Set(reach.upstreams.map((u) => u.app));
  if (reach.managementRole) reachedIds.add("management");
  const reached: ConnectionApp[] = [];
  const waiting: WaitingApp[] = [];
  for (const app of consoleApps()) {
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
