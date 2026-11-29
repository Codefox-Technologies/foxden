import type { RpcId, RpcResponse } from "./types";

/**
 * The few JSON-RPC and tool-result shapes every gateway module answers with.
 */

export const ok = (id: RpcId, result: unknown): RpcResponse => ({ jsonrpc: "2.0", id, result });
export const err = (id: RpcId, code: number, message: string): RpcResponse => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});
export const toolError = (text: string) => ({ content: [{ type: "text", text }], isError: true });

export const textResult = (text: string) => ({ content: [{ type: "text", text }] });

/** A call's arguments: the object it sent, or none. */
export function asArgs(raw: unknown): Record<string, unknown> {
  return (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
}
