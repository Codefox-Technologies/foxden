"use client";

import NextLink from "next/link";
import { buttonClass } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/packages/brand/react/Popover";
import { newPostHref } from "./entry";

/** Only a post takes the day: an email's day is when it is scheduled. */
export function NewMenu({ day, compact = false, label }: { day?: string; compact?: boolean; label?: string }) {
  return (
    <Menu>
      <MenuTrigger className={compact ? "growth-cal-day-add" : buttonClass({ variant: "primary" })} aria-label={label ?? (compact ? "New" : undefined)}>
        <Icon name="plus" size={compact ? 14 : 16} />
        {compact ? null : "New"}
      </MenuTrigger>
      <MenuContent align={compact ? "start" : "end"}>
        <MenuItem asChild>
          <NextLink href={newPostHref(day)}>
            <Icon name="send" /> Post
          </NextLink>
        </MenuItem>
        <MenuItem asChild>
          <NextLink href="/campaigns?new=1">
            <Icon name="mail" /> Email
          </NextLink>
        </MenuItem>
        <MenuItem asChild>
          <NextLink href="/journeys?new=1">
            <Icon name="route" /> Journey
          </NextLink>
        </MenuItem>
        <MenuItem asChild>
          <NextLink href="/pages">
            <Icon name="layout" /> Page
          </NextLink>
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
