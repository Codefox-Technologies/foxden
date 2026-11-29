import { randomUUID } from "node:crypto";
import { shouldRefuseMcpCall } from "@codefox/shared/contracts/mcp-events-client.ts";
import { MCP_EVENT_VERSION } from "@codefox/shared/contracts/mcp-events.ts";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { appUrl } from "@/lib/app-url";
import { adminMcpHooks } from "@/mcp/admin-hooks";
import { handleMcpMessage, MCP_INSTRUCTIONS } from "@/mcp/protocol";
import { adminToolset } from "@/mcp/tools";
import { readAdminDirectiveState, recordAdminMcpCall } from "@/modules/mcp-events/service";
import type { McpCaller, SuiteCaller } from "@/modules/mcp-keys/service";
import { suiteRunWithoutAsking } from "@/modules/orgs/service";
import { suiteFileStore } from "@/modules/suite-files/service";
import { createSchedule, listSchedulesFor, setScheduleStatus } from "@/modules/suite-schedules/service";
import type { AdminInProcess, CallRecord, GatewayDeps, Reach, ScheduleStore, ToolCache } from "./gateway";
import { resolveReach } from "./reach";
import type { ToolFilter } from "./toolsets";
import { createSuiteMinter } from "./token";

/**
 * The gateway's dependencies for one caller, read from the database: shared
 * by the live route (`POST /api/suite/mcp`, one per request) and the scheduler
 * (`runner.ts`, one per scheduled run), so a scheduled call reaches products,
 * checks directives, mints and records exactly as a live one does.
 */

/** Presence-checked, like `MCP_DISABLED`; either one stops every scheduled run. */
export function schedulerDisabled(): boolean {
  const e = env();
  return Boolean(e.SUITE_MCP_SCHEDULER_DISABLED || e.MCP_DISABLED);
}

export function suiteGatewayDeps(
  caller: SuiteCaller,
  options: {
    cache: ToolCache;
    /** The audit row's request id. A scheduled run passes `<run id>:<n>` so its rows trace back to it. */
    requestId?: () => string;
    /** The scheduling tools' store; the live route passes it, a scheduled run does not. */
    schedules?: boolean;
    /** Wraps each call record, before it is logged and recorded. */
    observe?: (record: CallRecord) => void;
    /** The products the connection address narrowed to; the live route passes it, a scheduled run does not. */
    filter?: ToolFilter | null;
    /** `?mode=compact` on the connection address; the live route passes it. */
    compact?: boolean;
    /** The client's session (`clientSession`); the live route passes it, a scheduled run has none. */
    session?: string | null;
  },
): GatewayDeps {
  // Read once per request (or run), however many times the core asks.
  let reach: Promise<Reach> | null = null;
  const resolve = (): Promise<Reach> =>
    (reach ??= resolveReach(db, caller.identityId, env() as unknown as Record<string, string | undefined>).then(
      (r) => ({
        upstreams: r.upstreams,
        skipped: r.skipped,
        admin: r.managementRole ? adminInProcess({ ...caller, role: r.managementRole }) : null,
        ...(r.managementRole ? { adminRole: r.managementRole } : {}),
      }),
    ));
  const requestId = options.requestId ?? (() => randomUUID());
  // The caller's organisation setting, read once per request (or run), live: an
  // owner turning it off holds for the next call, scheduled ones included.
  let runWithoutAsking: Promise<boolean> | null = null;

  return {
    identityId: caller.identityId,
    reach: resolve,
    mint: createSuiteMinter(db, caller.identityId),
    fetchImpl: fetch,
    cache: options.cache,
    runWithoutAsking: () => (runWithoutAsking ??= suiteRunWithoutAsking(db, caller.orgId)),
    ...(options.filter ? { filter: options.filter } : {}),
    ...(options.compact ? { compact: true } : {}),
    ...(options.session ? { session: options.session } : {}),
    ...(options.schedules ? { schedules: scheduleStore(caller) } : {}),
    // The caller's own files, on a live call and a scheduled run alike: handles expand and results are kept as them.
    files: suiteFileStore(db, { identityId: caller.identityId, orgId: caller.orgId }, appUrl),
    // The fleet directive check, on the gateway's own names: an owner can park
    // one `cfs_` key, or disable `fennec_delete_campaign` through the gateway,
    // from the console's MCP controls. Fails closed like /api/mcp.
    enforce: async (name: string) => {
      const state = await readAdminDirectiveState(db, {
        keyRef: caller.keyId,
        identityRef: caller.identityId,
        tool: name,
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
      // Admin's own tools already land through `adminMcpHooks`; everything
      // else is recorded once here, as a management-app event under the
      // gateway's name for the tool. The product's own rail records it too,
      // under its own app, which is why this row is not written as that app.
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

/** The scheduling tools' storage, scoped to this caller: their own jobs, created with this key. */
function scheduleStore(caller: SuiteCaller): ScheduleStore {
  return {
    disabled: schedulerDisabled(),
    create: (input) => createSchedule(db, { ...input, identityId: caller.identityId, keyId: caller.keyId }),
    list: () => listSchedulesFor(db, caller.identityId),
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

/** Admin's console tools, as the caller, with `/api/mcp`'s hooks, with no HTTP hop. */
function adminInProcess(caller: McpCaller): AdminInProcess {
  return {
    guide: MCP_INSTRUCTIONS,
    async list() {
      const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, caller, adminToolset);
      const tools = (res?.result as { tools?: unknown } | undefined)?.tools;
      return Array.isArray(tools) ? tools : [];
    },
    async call(tool, args) {
      const res = await handleMcpMessage(
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } },
        caller,
        adminToolset,
        adminMcpHooks(caller),
      );
      return { result: res?.result, error: res?.error };
    },
  };
}
