import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Whether the work in hand came through the MCP rail: `buildWriteLayer` runs every write inside
 * `onToolRail`, and each transaction opened there sets `fennec.via_tool`, which migration 0228's trigger
 * reads to mark a contact an assistant made or whose address or name it changed. A mirroring product holds
 * such a contact out of a live ad audience until a person lets it in.
 */
const rail = new AsyncLocalStorage<true>();

export const viaToolRail = (): boolean => rail.getStore() === true;

export function onToolRail<T extends object>(layer: T): T {
  const out = {} as Record<string, unknown>;
  for (const [key, value] of Object.entries(layer)) out[key] = typeof value === "function" ? (...args: unknown[]) => rail.run(true, () => (value as (...a: unknown[]) => unknown)(...args)) : value;
  return out as T;
}
