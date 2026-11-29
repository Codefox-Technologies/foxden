/**
 * Browser storage that never throws. A denied or full store falls back to
 * memory for the page's lifetime; memory holds a key only while its last write
 * failed, so it always holds the newest value.
 */

export type SafeStorage = {
  get(key: string): string | null;
  set(key: string, value: string): boolean;
  remove(key: string): void;
};

function wrap(area: () => Storage): SafeStorage {
  const memory = new Map<string, string>();
  return {
    get(key) {
      const held = memory.get(key);
      if (held !== undefined) return held;
      try {
        return area().getItem(key);
      } catch {
        return null;
      }
    },
    set(key, value) {
      try {
        area().setItem(key, value);
        memory.delete(key);
        return true;
      } catch {
        memory.set(key, value);
        return false;
      }
    },
    remove(key) {
      memory.delete(key);
      try {
        area().removeItem(key);
      } catch {
        // Nothing was written where nothing can be removed.
      }
    },
  };
}

export const safeSession = wrap(() => sessionStorage);
export const safeLocal = wrap(() => localStorage);

/** Believed only when still one of `allowed`: an old build's value reads as nothing. */
export function readChoice<T extends string>(key: string, allowed: readonly T[]): T | undefined {
  const value = safeLocal.get(key);
  return allowed.find((a) => a === value);
}

/** `null` forgets it. */
export function writeChoice(key: string, value: string | null): void {
  if (value === null) safeLocal.remove(key);
  else safeLocal.set(key, value);
}
