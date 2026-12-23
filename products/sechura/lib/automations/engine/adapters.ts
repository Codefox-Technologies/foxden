import type { ActionKind, EffectAdapter } from "../contract";

/**
 * An action with no adapter fails its node `adapter_unavailable`. On globalThis: every bundle sees one
 * registry.
 */
const g = globalThis as unknown as { __sechuraEffectAdapters?: Map<string, EffectAdapter> };
const registry: Map<string, EffectAdapter> = (g.__sechuraEffectAdapters ??= new Map());

export function registerEffectAdapter(adapter: EffectAdapter): void {
  for (const k of adapter.kinds) registry.set(k, adapter);
}

export function adapterFor(kind: ActionKind): EffectAdapter | undefined {
  return registry.get(kind);
}
