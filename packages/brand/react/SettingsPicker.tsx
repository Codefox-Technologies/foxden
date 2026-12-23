"use client";

import type { ComponentProps, MouseEvent } from "react";

/**
 * For a product whose settings frame stays mounted from one page to the next: the list would otherwise stay open
 * over the page it just opened.
 */
export function closeOnRow(event: Pick<MouseEvent<HTMLDetailsElement>, "target" | "currentTarget">) {
  const target = event.target as Element | null;
  if (target?.closest?.("a[href]")) event.currentTarget.open = false;
}

/** `SettingsMenu`'s narrow-screen picker: a native disclosure, so it opens before hydration, that closes once a row is followed. */
export function SettingsPicker(props: ComponentProps<"details">) {
  return <details {...props} onClick={closeOnRow} />;
}
