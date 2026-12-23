import { logicalKey, type LocaleDirection } from "./locale-defaults.ts";

/** Native checkbox changes expressed as an immutable group value. */
export function checkedValues(values: readonly string[], value: string, checked: boolean): string[] {
  return checked ? [...new Set([...values, value])] : values.filter((item) => item !== value);
}

/** Use the same selection rule during render and after a browser's native reset. */
export function choiceChecked(value: string | readonly string[], option: string): boolean {
  return typeof value === "string" ? value === option : value.includes(option);
}

/**
 * The picked option, -1 when the value is none of them, and the row's one tab stop: the picked option, or the
 * first when nothing is picked, so the row stays in the keyboard order.
 */
export function segmentedPick(values: readonly string[], value: string): { index: number; tabStop: number } {
  const index = values.indexOf(value);
  return { index, tabStop: index < 0 ? 0 : index };
}

/**
 * A row wider than its place scrolls and its items are not equal, so the thumb follows the chosen item's own box
 * (`x`, `w`, from the row's padding edge). `scrollLeft` shows the whole item with `margin` to spare, or is the
 * row's own when it is already in view.
 */
export function segmentedThumb(
  item: { offsetLeft: number; offsetWidth: number },
  row: { scrollLeft: number; clientWidth: number },
  margin = 4,
): { x: number; w: number; scrollLeft: number } {
  const start = item.offsetLeft - margin;
  const end = item.offsetLeft + item.offsetWidth + margin;
  const scrollLeft = start < row.scrollLeft ? Math.max(0, start) : end > row.scrollLeft + row.clientWidth ? end - row.clientWidth : row.scrollLeft;
  return { x: item.offsetLeft, w: item.offsetWidth, scrollLeft };
}

/**
 * ArrowRight is the next radio, or ArrowLeft under rtl. Engines disagree here (WebKit keeps ArrowLeft as previous
 * under rtl), so the group decides; vertical arrows stay native.
 */
export function radioStep(key: string, direction: LocaleDirection = "ltr"): 1 | -1 | 0 {
  const logical = logicalKey(key, direction);
  return logical === "ArrowRight" ? 1 : logical === "ArrowLeft" ? -1 : 0;
}

/** The radio a step lands on, wrapping as native radios do; skips none, since the caller passes only enabled ones. */
export function radioTarget(count: number, current: number, step: 1 | -1): number {
  return count === 0 || current < 0 ? -1 : (current + step + count) % count;
}
