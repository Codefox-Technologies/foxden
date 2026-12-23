import type { ComponentProps } from "react";
import { cx } from "@/packages/brand/react/cx";
import { SettingsSection as LibrarySection } from "@/packages/brand/react/Layouts";

const SHORT = 56;

/**
 * The description is always text under the heading, never a hover title: a phone and a keyboard reach it
 * as well as a pointer.
 */
export function SettingsSection({ description, className, ...rest }: ComponentProps<typeof LibrarySection>) {
  const long = typeof description === "string" && description.length > SHORT;
  return <LibrarySection {...rest} className={cx(className, long && "growth-settings-long")} description={description} />;
}
