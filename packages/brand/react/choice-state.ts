import { logicalKey, type LocaleDirection } from "./locale-defaults.ts";

/** Native checkbox changes expressed as an immutable group value. */
export function checkedValues(values: readonly string[], value: string, checked: boolean): string[] {
  return checked ? [...new Set([...values, value])] : values.filter((item) => item !== value);
}

/** Use the same selection rule during render and after a browser's native reset. */
export function choiceChecked(value: string | readonly string[], option: string): boolean {
  return typeof value === "string" ? value === option : value.includes(option);
}

/** A horizontal arrow's step through a radio group: the next radio is
 * ArrowRight, or ArrowLeft under rtl, as the row reads. Engines disagree here
 * (WebKit keeps ArrowLeft as the previous radio under rtl), so the group
 * decides rather than the browser; vertical arrows stay native. */
export function radioStep(key: string, direction: LocaleDirection = "ltr"): 1 | -1 | 0 {
  const logical = logicalKey(key, direction);
  return logical === "ArrowRight" ? 1 : logical === "ArrowLeft" ? -1 : 0;
}

/** The radio a step lands on, wrapping as native radios do; skips none, since the caller passes only enabled ones. */
export function radioTarget(count: number, current: number, step: 1 | -1): number {
  return count === 0 || current < 0 ? -1 : (current + step + count) % count;
}
