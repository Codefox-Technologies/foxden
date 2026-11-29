"use client";

import { ChevronDown } from "lucide-react";
import { buttonClass } from "@brand/react/controls";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { toast } from "@brand/react/Toaster";
import type { BulkResult } from "@/modules/bulk/service";

/** "Assign to…" or "Move to stage…" on a list's bulk bar: one pick changes every row selected. */
export function BulkMenu({
  label,
  options,
  onPick,
  disabled,
}: {
  label: string;
  options: readonly { value: string; label: string; danger?: boolean }[];
  onPick: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <Menu>
      <MenuTrigger className={buttonClass()} disabled={disabled}>
        {label}
        <ChevronDown className="size-4" aria-hidden />
      </MenuTrigger>
      <MenuContent aria-label={label} className="max-h-80 max-w-[calc(100vw-2rem)] overflow-y-auto">
        {options.map((o) => (
          <MenuItem key={o.value || "none"} tone={o.danger ? "danger" : undefined} onSelect={() => onPick(o.value)}>
            <span className="min-w-0 flex-1 truncate">{o.label}</span>
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

/** "3 moved, 1 refused", with each refusal's sentence underneath. */
export function announceBulk(
  result: BulkResult | { error: string },
  words: { done: (count: number) => string; refused: (count: number) => string },
) {
  if ("error" in result) {
    toast(result.error, { tone: "danger" });
    return;
  }
  const title = [words.done(result.done), ...(result.refused ? [words.refused(result.refused)] : [])].join(", ");
  toast(title, {
    tone: result.refused ? (result.done ? "info" : "danger") : "success",
    description: result.reasons.join(" ") || undefined,
  });
}
