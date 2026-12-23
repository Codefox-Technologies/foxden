import { randomUUID } from "node:crypto";
import { shouldRefuseMcpCall } from "@codefox/shared/contracts/mcp-events-client.ts";
import { MCP_EVENT_VERSION } from "@codefox/shared/contracts/mcp-events.ts";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { appUrl } from "@/lib/app-url";
import { adminMcpHooks } from "@/mcp/admin-hooks";
import { everyonesTools } from "@/mcp/personal-tools";
import { handleMcpMessage, MCP_INSTRUCTIONS, type McpToolset } from "@/mcp/protocol";
import { adminToolset } from "@/mcp/tools";
import { readAdminDirectiveState, recordAdminMcpCall } from "@/modules/mcp-events/service";
import type { McpCaller, SuiteCaller } from "@/modules/mcp-keys/service";
import { outsideWaits, suiteRunWithoutAsking } from "@/modules/orgs/service";
import { suiteFileStore } from "@/modules/suite-files/service";
import { keepCall, listKept } from "@/modules/suite-waiting/service";
import { createSchedule, listSchedulesFor, setScheduleStatus } from "@/modules/suite-schedules/service";
import type { ToolCache } from "./listing";
import { routeName } from "./names";
import { resolveReach } from "./reach";
import { bothFilters, filterAllows, keyFilter, type ToolFilter } from "./toolsets";
import { createSuiteMinter } from "./token";
import type { WaitingStore } from "./outside";
import type { AdminInProcess, CallRecord, GatewayDeps, Reach, ScheduleStore } from "./types";

/**
 * Shared by the live route and the scheduler (`runner.ts`), so a scheduled call reaches products, checks
 * directives, mints and records exactly as a live one does.
 */

/** Presence-checked; `MCP_DISABLED` stops every scheduled run too. */
export function schedulerDisabled(): boolean {
  const e = env();
  return Boolean(e.SUITE_MCP_SCHEDULER_DISABLED || e.MCP_DISABLED);
}

export function suiteGatewayDeps(
  caller: SuiteCaller,
  options: {
    cache: ToolCache;
    /** A scheduled run passes `<run id>:<n>` so its rows trace back to it. */
    requestId?: () => string;
    /** The live route passes it, a scheduled run does not. */
    schedules?: boolean;
    /**
     * An assistant asks, live or on a schedule: what reaches outside the company waits for its person
     * (`outside.ts`).
     */
    assistant?: boolean;
    /** Before it is logged and recorded. */
    observe?: (record: CallRecord) => void;
    /** The live route passes it, a scheduled run does not. */
    filter?: ToolFilter | null;
    /** Anything but `?mode=full` on the connection address. */
    compact?: boolean;
    session?: string | null;
    /** A script stops with the live request. */
    signal?: AbortSignal;
    /** Every token it mints says so (`SCHEDULED_RUN_CLAIM`), so nobody counts as behind it. */
    scheduled?: boolean;
  },
): GatewayDeps {
  const requestId = options.requestId ?? (() => randomUUID());
  // Read once per request (or run), however many times the core asks.
  let reach: Promise<Reach> | null = null;
  const resolve = (): Promise<Reach> =>
    (reach ??= resolveReach(db, caller.identityId, env() as unknown as Record<string, string | undefined>).then(
      (r) => ({
        upstreams: r.upstreams,
        skipped: r.skipped,
        admin: r.managementRole
          ? adminInProcess({ ...caller, role: r.managementRole }, requestId, adminToolset)
          : { ...adminInProcess({ ...caller, role: "member" }, requestId, everyonesTools), guide: EVERYONES_GUIDE, only: EVERYONES_NAMES },
        ...(r.managementRole ? { adminRole: r.managementRole } : {}),
      }),
    ));
  // Read once per request (or run), live: an owner turning it off holds for the next call, scheduled ones
  // included.
  let runWithoutAsking: Promise<boolean> | null = null;
  // Here, so the key's own limits hold on every road a call takes: the gateway, the API, a schedule, a kept call let go.
  const filter = bothFilters(options.filter, keyFilter(caller));

  return {
    identityId: caller.identityId,
    reach: resolve,
    mint: createSuiteMinter(db, caller.identityId, { scheduled: options.scheduled === true }),
    fetchImpl: fetch,
    cache: options.cache,
    runWithoutAsking: () => (runWithoutAsking ??= suiteRunWithoutAsking(db, caller.orgId)),
    ...(filter ? { filter } : {}),
    ...(options.compact ? { compact: true } : {}),
    ...(options.session ? { session: options.session } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.assistant ? { waiting: waitingStore(caller) } : {}),
    ...(options.schedules ? { schedules: scheduleStore(caller) } : {}),
    // On a live call and a scheduled run alike.
    files: suiteFileStore(db, { identityId: caller.identityId, orgId: caller.orgId }, appUrl),
    // On the gateway's own names, so an owner can park one `cfs_` key or disable `fennec_delete_lead`. Fails
    // closed (`directiveRefusal`).
    enforce: async (name: string) => {
      const route = routeName(name);
      const state = await readAdminDirectiveState(db, {
        keyRef: caller.keyId,
        identityRef: caller.identityId,
        tool: name,
        // Admin's own tools are recorded by its hooks under their own names, not the gateway's.
        ...(route?.product.app === "management" ? { alsoRecordedAs: route.tool } : {}),
      });
      const decision = shouldRefuseMcpCall(state);
      return decision.refuse ? decision.code : null;
    },
    onCall: async (r: CallRecord) => {
      options.observe?.(r);
      const ms = r.finishedAt.getTime() - r.startedAt.getTime();
      console.info(
        `[suite-mcp] call identity=${caller.identityId} key=${caller.keyId} product=${r.app} tool=${r.tool} ` +
          `outcome=${r.outcome} code=${r.errorCode ?? "-"} ms=${ms}`,
      );
      // Admin's own tools already land through `adminMcpHooks`. Everything else is recorded here as a management
      // event, because the product's own rail records it under its own app.
      if (r.inProcess) return;
      await recordAdminMcpCall(db, {
        v: MCP_EVENT_VERSION,
        app: "management",
        requestId: requestId(),
        keyRef: caller.keyId,
        identityRef: caller.identityId,
        tool: r.tool,
        status: r.outcome,
        errorCode: r.errorCode,
        startedAt: r.startedAt.toISOString(),
        finishedAt: r.finishedAt.toISOString(),
        bytesIn: r.bytesIn,
        bytesOut: r.bytesOut,
      }).catch(() => {});
    },
    onListFailure: (app: string, outcome: string) => {
      console.warn(`[suite-mcp] list identity=${caller.identityId} product=${app} left out: ${outcome}`);
    },
  };
}

function waitingStore(caller: SuiteCaller): WaitingStore {
  let on: Promise<boolean> | null = null;
  return {
    on: () => (on ??= caller.sendsAlone ? Promise.resolve(false) : outsideWaits(db, caller.orgId)),
    keep: (call) => keepCall(db, caller, call),
    // What another app answered is not for a key limited to some.
    list: async () => (await listKept(db, caller.identityId)).filter((call) => filterAllows(keyFilter(caller), routeName(call.tool)?.product.prefix ?? "")),
    url: appUrl("/waiting"),
  };
}

/** Scoped to this caller: their own jobs, created with this key. */
function scheduleStore(caller: SuiteCaller): ScheduleStore {
  return {
    disabled: schedulerDisabled(),
    create: (input) => createSchedule(db, { ...input, identityId: caller.identityId, keyId: caller.keyId }),
    // A summary is what a run printed, from any app: a key limited to some is not shown it.
    list: async () => (await listSchedulesFor(db, caller.identityId)).map((job) => (caller.onlyApps ? { ...job, lastSummary: null } : job)),
    setStatus: (id, action) =>
      setScheduleStatus(db, {
        id,
        action,
        actorIdentityId: caller.identityId,
        ownerIdentityId: caller.identityId,
        keyId: caller.keyId,
      }),
  };
}

const EVERYONES_NAMES: ReadonlySet<string> = new Set(everyonesTools.map((tool) => tool.def.name));
const EVERYONES_GUIDE =
  "Foxden Admin, without access to its console: your own notifications from every app, and report_bug for a problem in any of them.";

/** Audited by their own hooks, with no HTTP hop. */
function adminInProcess(caller: McpCaller, requestId: () => string, toolset: McpToolset): AdminInProcess {
  return {
    guide: MCP_INSTRUCTIONS,
    async list() {
      const res = await handleMcpMessage({ method: "tools/list" }, caller, toolset);
      const tools = (res.result as { tools?: unknown } | undefined)?.tools;
      return Array.isArray(tools) ? tools : [];
    },
    async call(tool, args) {
      const res = await handleMcpMessage(
        { method: "tools/call", params: { name: tool, arguments: args } },
        caller,
        toolset,
        adminMcpHooks(caller, requestId),
      );
      return { result: res.result, error: res.error };
    },
  };
}
