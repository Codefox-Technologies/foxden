"use client";

import NextLink from "next/link";
import { buttonClass } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/packages/brand/react/Popover";

/** Each item opens its kind's create page with `?plan=`. */
export function NewInPlan({ label, menuLabel, items }: { label: string; menuLabel: string; items: ReadonlyArray<{ href: string; label: string }> }) {
  return (
    <Menu>
      <MenuTrigger className={buttonClass({ variant: "secondary" })}>
        <Icon name="plus" size={16} />
        {label}
      </MenuTrigger>
      <MenuContent align="end" aria-label={menuLabel}>
        {items.map((i) => (
          <MenuItem asChild key={i.href}>
            <NextLink href={i.href}>{i.label}</NextLink>
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
