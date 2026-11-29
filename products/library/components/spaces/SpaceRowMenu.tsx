"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { pinSpaceAction } from "@/app/(app)/spaces/actions";
import { MoreIcon, PinIcon, SettingsIcon, TrashIcon } from "@/components/icons";
import { orToast } from "@/components/settings/saved";
import { Icon } from "@/packages/brand/react/icons";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/packages/brand/react/Popover";
import { toast } from "@/packages/brand/react/toast-store";
import { SpaceClosingDialog, type ClosingMode } from "./SpaceClosing";

/**
 * A space's row in a list of spaces, its actions behind one button at the row's end (den canon v9, 7.5): pin it to
 * your sidebar or unpin it, open its people and settings, and for its managers archive or delete it, each behind the
 * confirm that says what stays and what goes (SpaceClosingDialog). The pin's own Undo is pressing it again, so its
 * toast offers that.
 */
export function SpaceRowMenu({ space, pinned, manages, trashDays }: { space: { id: string; slug: string; name: string; typePlural: string | null }; pinned: boolean; /** They manage it, and it is not a personal space. */ manages: boolean; trashDays: number }) {
  const router = useRouter();
  const [ending, setEnding] = useState<ClosingMode | null>(null);
  const pin = (next: boolean) =>
    void orToast(next ? "Could not pin it." : "Could not unpin it.", async () => {
      const r = await pinSpaceAction(space.id, next);
      if (r.error) throw new Error(r.error);
      router.refresh();
      toast(next ? `${space.name} is pinned to your sidebar.` : `${space.name} is unpinned from your sidebar.`, { tone: "success", action: { label: "Undo", onClick: () => pin(!next) } });
    });
  const icon = (node: React.ReactNode) => <span className="fx-menu-icon">{node}</span>;
  return (
    <>
      <Menu>
        <MenuTrigger className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-sm" aria-label={`Actions for ${space.name}`} title={`Actions for ${space.name}`}>
          <MoreIcon size={16} />
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem onSelect={() => pin(!pinned)}>
            {icon(<PinIcon size={16} filled={pinned} />)}
            {pinned ? "Unpin from your sidebar" : "Pin to your sidebar"}
          </MenuItem>
          <MenuItem asChild>
            <Link href={`/s/${space.slug}/settings/people`}>
              {icon(<SettingsIcon size={16} />)}
              People and settings
            </Link>
          </MenuItem>
          {manages && (
            <>
              <MenuSeparator />
              <MenuItem onSelect={() => setEnding("archive")}>
                {icon(<Icon name="archive" />)}
                Archive
              </MenuItem>
              <MenuItem tone="danger" onSelect={() => setEnding("delete")}>
                {icon(<TrashIcon size={16} />)}
                Delete
              </MenuItem>
            </>
          )}
        </MenuContent>
      </Menu>
      {manages && <SpaceClosingDialog space={{ id: space.id, name: space.name, typePlural: space.typePlural }} mode={ending} onModeChange={setEnding} onClose={() => setEnding(null)} trashDays={trashDays} />}
    </>
  );
}
