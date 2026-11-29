"use client";

import { useTransition } from "react";
import { buttonClass } from "@/packages/brand/react/controls";
import { Menu, MenuContent, MenuItem, MenuTrigger, Tooltip } from "@/packages/brand/react/Popover";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { setPageWatchAction } from "@/app/(app)/settings/notification-actions";
import type { WatchMode } from "@/lib/db/schema";
import type { PageWatchChoice } from "@/lib/watches/watch";
import { CheckIcon, WatchIcon } from "./icons";

interface WatchProps { pageId: string; mode: WatchMode | null; watching: boolean; through: string | null }

function useChoose(pageId: string) {
  const [pending, start] = useTransition();
  const choose = (next: PageWatchChoice) =>
    start(async () => {
      try {
        const result = await setPageWatchAction(pageId, next);
        if (result.error) toastError("Watching was not changed", new Error(result.error));
        else if (result.notice) toast(result.notice);
      } catch (error) {
        toastError("Watching was not changed", error);
      }
    });
  return { pending, choose };
}

/** The three choices, as items of whichever menu holds them. */
function WatchItems({ mode, watching, choose }: { mode: WatchMode | null; watching: boolean; choose: (next: PageWatchChoice) => void }) {
  const mark = (on: boolean) => <span className="fx-menu-icon">{on ? <CheckIcon /> : null}</span>;
  return (
    <>
      <MenuItem onSelect={() => choose("page")} aria-current={mode === "page" || undefined}>
        {mark(mode === "page")}
        Watch this page
      </MenuItem>
      <MenuItem onSelect={() => choose("branch")} aria-current={mode === "branch" || undefined}>
        {mark(mode === "branch")}
        Watch this page and everything inside it
      </MenuItem>
      {watching && (
        <MenuItem onSelect={() => choose("stopped")}>
          {mark(false)}
          Stop watching
        </MenuItem>
      )}
    </>
  );
}

/** The page head's Watch: its bell opens three choices. The server action re-checks the person's right to read it. */
export function WatchMenu({ pageId, mode, watching, through }: WatchProps) {
  const { pending, choose } = useChoose(pageId);
  const label = watching ? (through ? `Watching, through ${through}` : "Watching") : "Watch";
  return (
    <Menu>
      <Tooltip content={watching ? "You are told when this page changes" : "Watch: be told when this page changes"}>
        <MenuTrigger className={buttonClass({ variant: "ghost", className: "fx-btn-icon" })} aria-label={label} aria-busy={pending || undefined} data-watching={watching ? "" : undefined}>
          <WatchIcon on={watching} />
        </MenuTrigger>
      </Tooltip>
      <MenuContent align="end">
        <WatchItems mode={mode} watching={watching} choose={choose} />
      </MenuContent>
    </Menu>
  );
}

/** The same choices inside a page's "More actions" on a phone, where its head keeps only Share and that menu. */
export function WatchMenuItems({ pageId, mode, watching }: WatchProps) {
  const { choose } = useChoose(pageId);
  return <WatchItems mode={mode} watching={watching} choose={choose} />;
}
