/**
 * The optional modules switched off, as the last settings read found the stored `disabled_modules` row.
 * Kept in memory per server process because `features.module()` is asked synchronously; another process
 * follows on its next request or cycle. In `common/` because `src/proxy.ts` imports nothing from
 * `config/`. `undefined` means no row is stored: the box's `DISABLED_MODULES` still stands.
 */
const STORED_OFF = Symbol.for("fennec.disabledModules");
const stored = globalThis as { [STORED_OFF]?: readonly string[] };

/** `undefined`: there is no row. */
export function rememberSwitchedOffModules(names: readonly string[] | undefined): void {
  stored[STORED_OFF] = names;
}

/** Else the box's `DISABLED_MODULES` while no row is stored. */
export function switchedOffModuleNames(): readonly string[] {
  return stored[STORED_OFF] ?? environmentModuleNames();
}

export function environmentModuleNames(): string[] {
  return (process.env.DISABLED_MODULES ?? "")
    .split(/[,\s]+/)
    .map((m) => m.trim())
    .filter(Boolean);
}
