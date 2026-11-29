"use client";

import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { cx } from "@/components/ui";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";

/** The periods a page shows as pills; the rest are under "More". */
const PERIOD_PILLS = ["today", "this_week", "this_month", "custom"] as const;

/**
 * A period menu (REP-14): the same periods on Reports, the Overview,
 * dashboards and Sales performance, every one of the report engine's
 * (`PERIOD_PRESETS`), plus any two dates. The page's usual ones stay one
 * click away as pills; the rest sit behind "More", which names the period
 * when it is one of them. Links, as `Segmented`: the period is the URL's.
 */
export function PeriodPicker({
  label,
  moreLabel,
  value,
  options,
  pills = PERIOD_PILLS,
  className,
}: {
  /** The group's accessible name. */
  label: string;
  moreLabel: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string; href: string }>;
  /** The values drawn as pills, in their order. */
  pills?: readonly string[];
  className?: string;
}) {
  const shown = pills.flatMap((v) => options.filter((o) => o.value === v));
  const rest = options.filter((o) => !pills.includes(o.value));
  const current = rest.find((o) => o.value === value);
  return (
    <div className={cx("flex flex-wrap items-center gap-1.5", className)}>
      <SegmentedLinks label={label} value={value} options={shown} href={(v) => shown.find((o) => o.value === v)!.href} />
      {rest.length > 0 ? (
        <Menu>
          <MenuTrigger
            className={cx("fx-btn fx-btn-ghost fx-btn-sm inline-flex items-center gap-1", current && "bg-card font-semibold text-foreground shadow-sm")}
            aria-label={current ? `${label}: ${current.label}` : moreLabel}
          >
            {current?.label ?? moreLabel}
            <ChevronDown size={14} aria-hidden />
          </MenuTrigger>
          <MenuContent align="start" aria-label={label}>
            {rest.map((o) => (
              <MenuItem key={o.value} asChild>
                <Link href={o.href} scroll={false} aria-current={o.value === value ? "true" : undefined}>
                  {o.label}
                </Link>
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      ) : null}
    </div>
  );
}
