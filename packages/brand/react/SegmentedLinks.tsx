import type { ComponentProps, ReactNode } from "react";
import { Segmented } from "./Filter";

type LinkOption<T extends string> = { value: T; label: ReactNode; title?: string; hint?: ReactNode; icon?: ReactNode };

/**
 * `Segmented` as a row of links whose destination is a function of the value,
 * for a server page: the choice is state that belongs in the URL, so it
 * survives a refresh, a paste and Back, and the page stays a server component.
 * Segmented itself is a client component and cannot be handed a function from
 * the server; this one has no "use client", so the function runs where the
 * page does and only strings cross.
 *
 * `variant="underline"` is the flat tab row (a page's tabs), `tray` the inset
 * track. `current` defaults to "true", the marker a filter or view switch
 * wears; a nav whose options are separate pages passes "page".
 */
export function SegmentedLinks<T extends string>({
  options,
  href,
  current = "true",
  ...props
}: Omit<ComponentProps<typeof Segmented>, "options" | "value" | "defaultValue" | "onValueChange" | "name" | "submitOnChange" | "current"> & {
  /** The choices, each a value and its label; the link for each is href(value). */
  options: readonly LinkOption<T>[];
  /** The selected value; one that names no option draws no marker. */
  value: T;
  /** Where choosing a value goes. */
  href: (value: T) => string;
  /** aria-current on the selected link: "true" (the default) for a filter or view switch, "page" when the options are separate pages. */
  current?: "true" | "page";
}) {
  return <Segmented {...props} current={current} options={options.map((option) => ({ ...option, href: href(option.value) }))} />;
}
