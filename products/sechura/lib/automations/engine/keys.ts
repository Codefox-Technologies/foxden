import { createHash } from "node:crypto";
import { env } from "@/lib/config/env";
import type { Id } from "@/lib/core/types";

/** One job per (run, node, iteration), per wait, per correlation event. */
export const nodeJobKey = (runId: Id, nodeId: string, iteration: number) => `automation.node:${runId}:${nodeId}:${iteration}`;
export const waitDueKey = (waitId: Id) => `automation.wait_due:${waitId}`;
export const waitTimeoutKey = (waitId: Id) => `automation.wait_timeout:${waitId}`;

export function messageIdFor(effectId: string): string {
  const host = new URL(env().BASE_URL).hostname;
  return `e.${createHash("sha256").update(effectId).digest("hex").slice(0, 32)}@${host}`;
}
