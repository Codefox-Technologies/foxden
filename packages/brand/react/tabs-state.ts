import { logicalKey, type LocaleDirection } from "./locale-defaults.ts";
import { rove } from "./overlay.ts";

/** The tab grammar, independent of React and the browser. */
export type TabChoice = { value: string; disabled?: boolean };
export type TabActivation = "auto" | "manual";

export function tabValue(items: readonly TabChoice[], requested?: string): string | undefined {
  return items.find(item => item.value === requested && !item.disabled)?.value ?? items.find(item => !item.disabled)?.value;
}

/** Under rtl the tab row runs from the right, so ArrowLeft is the next tab.
 * `true` is the older spelling of "rtl" and still works. */
export function tabKey(items: readonly TabChoice[], current: string, input: string, activation: TabActivation = "auto", direction: LocaleDirection | boolean = "ltr"): { focus: string; select?: string } | null {
  const key = logicalKey(input, direction === true ? "rtl" : direction === false ? "ltr" : direction);
  const enabled = items.filter(item => !item.disabled);
  const at = enabled.findIndex(item => item.value === current);
  if (key === "Enter" || key === " ") return at < 0 ? null : { focus: current, select: current };
  const movement = key === "ArrowRight" ? "ArrowDown" : key === "ArrowLeft" ? "ArrowUp" : key;
  if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(key)) return null;
  const next = rove(movement, enabled.length, at);
  if (next === null) return null;
  const focus = enabled[next]!.value;
  return activation === "auto" ? { focus, select: focus } : { focus };
}

export function tabIds(prefix: string, value: string) {
  const key = encodeURIComponent(value);
  return { tab: `${prefix}-tab-${key}`, panel: `${prefix}-panel-${key}` };
}

/** Merge a tab target into the current record without losing filters or repeated
 * query keys. Kept local because brand has no shared-package runtime dependency.
 * Other records and origins keep their own query, as ordinary links do. */
export function tabHref(current: string, target: string): string {
  const base = new URL(current, "https://den.invalid");
  const next = new URL(target, base);
  if (next.origin !== base.origin || next.pathname !== base.pathname) return target;
  for (const key of new Set(next.searchParams.keys())) {
    base.searchParams.delete(key);
    for (const value of next.searchParams.getAll(key)) base.searchParams.append(key, value);
  }
  if (target.includes("#")) base.hash = next.hash;
  return `${base.pathname}${base.search}${base.hash}`;
}

/** A native disclosure's progressive enhancement. Resolve direct children on
 * each event so async item updates work, and nested accordions stay independent. */
export function bindAccordion(root: HTMLElement, type: "single" | "multiple", state: () => { value?: readonly string[]; onValueChange?: (value: string[]) => void }): () => void {
  const details = () => Array.from(root.querySelectorAll<HTMLDetailsElement>(":scope > details"));
  const click = (event: MouseEvent) => {
    const summary = (event.target as Element).closest("summary");
    const detail = summary?.parentElement as HTMLDetailsElement | undefined;
    if (!detail || detail.parentElement !== root || event.defaultPrevented) return;
    const members = details();
    const open = members.filter(other => other.open).map(other => other.dataset.value!);
    const next = detail.open ? open.filter(key => key !== detail.dataset.value) : type === "single" ? [detail.dataset.value!] : [...open, detail.dataset.value!];
    if (state().value !== undefined) event.preventDefault();
    else if (type === "single" && !detail.open) members.forEach(other => { if (other !== detail) other.open = false; });
    state().onValueChange?.(next);
  };
  const toggle = (event: Event) => {
    const detail = event.target as HTMLDetailsElement;
    if (detail.parentElement !== root) return;
    const controlled = state().value;
    if (controlled !== undefined) {
      details().forEach(other => { other.open = controlled.includes(other.dataset.value!); });
    } else if (type === "single" && detail.open) {
      details().forEach(other => { if (other !== detail) other.open = false; });
    }
  };
  root.addEventListener("click", click);
  // toggle does not bubble, but capture observes new direct children too.
  root.addEventListener("toggle", toggle, true);
  return () => { root.removeEventListener("click", click); root.removeEventListener("toggle", toggle, true); };
}
