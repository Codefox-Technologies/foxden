/** Pane bounds and builder navigation. Resize arithmetic stays in rail-state;
 * listbox movement and typeahead stay in overlay. No browser state lives here. */
import { clamp, type PaneBounds } from "./rail-state.ts";
import { rove, menuTypeahead, type MenuSearch } from "./overlay.ts";

export function splitBounds(initial: number, min: number, max: number): PaneBounds {
  if (![initial, min, max].every(Number.isFinite) || min <= 0 || max < min) throw new RangeError("Pane bounds must be positive, finite and ordered.");
  return { min, max, initial: clamp(initial, min, max) };
}
export interface LayoutOption { value: string; label: string; disabled?: boolean }
export function optionMove(items: readonly LayoutOption[], current: string | undefined, key: string, search: MenuSearch = { text: "", at: 0 }, now = 0) {
  const enabled = items.filter(item => !item.disabled);
  const index = enabled.findIndex(item => item.value === current);
  const next = rove(key, enabled.length, index);
  if (next !== null) return { value: enabled[next]?.value, search: { text: "", at: 0 }, handled: true };
  if (key.length === 1 && key !== " ") {
    const found = menuTypeahead(enabled.map(item => item.label), index, key, search, now);
    return { value: found.index === null ? undefined : enabled[found.index]?.value, search: found, handled: true };
  }
  return { value: undefined, search, handled: false };
}
