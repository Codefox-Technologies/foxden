import type { SuitePresence } from "@codefox/shared/contracts/suite-graph.ts";
import type { McpCtx } from "@/lib/mcp/suite-auth";

/**
 * Foxden Admin mints a read for Growth only with proof of the person, never on Growth's secret alone: the suite
 * session at a screen (a password sign-in has none, so it reads nothing from other products), the gateway's call
 * token in a tool call, or the person's standing grant for a routine (`unattended`).
 */

export const callPresence = (ctx: Pick<McpCtx, "callToken">): SuitePresence | undefined => (ctx.callToken ? { kind: "call", token: ctx.callToken } : undefined);

export const UNATTENDED: SuitePresence = { kind: "unattended" };
