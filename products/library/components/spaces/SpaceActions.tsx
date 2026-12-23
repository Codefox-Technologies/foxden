"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/packages/brand/react/Popover";
import { ArtifactIcon, DownloadIcon, FolderPlusIcon, MoreIcon, PinIcon, SettingsIcon, TrashIcon, UploadIcon } from "@/components/icons";
import { Icon } from "@/packages/brand/react/icons";
import { SpaceClosingDialog, type ClosingMode } from "./SpaceClosing";
import { toast } from "@/packages/brand/react/toast-store";
import { orToast } from "@/components/settings/saved";
import { pinSpaceAction } from "@/app/(app)/spaces/actions";
import { useUpload } from "@/components/files/UploadFile";
import { NewPageDialog } from "@/components/pages/NewPageForm";

const vaultHref = (spaceId: string) => `/api/export/vault?space=${encodeURIComponent(spaceId)}`;

const MORE_WORDS = {
  trash: "Trash",
  download: "Download all pages",
  settings: "People and settings",
  archive: "Archive this space",
  remove: "Delete this space",
} as const;

/** A person who cannot write here gets only the actions that change no page. */
export function SpaceActions({ spaceId, slug, canEdit, pin, closing }: { spaceId: string; slug: string; canEdit: boolean; pin?: { pinned: boolean }; closing?: { name: string; typePlural: string | null; archived: boolean; afterDelete: string; trashDays: number } }) {
  const router = useRouter();
  const [making, setMaking] = useState<"folder" | "artifact" | null>(null);
  const [pinned, setPinned] = useState(pin?.pinned ?? false);
  const [ending, setEnding] = useState<ClosingMode | null>(null);
  const setPin = async (next: boolean) => {
    setPinned(next);
    await orToast(next ? "Could not pin it." : "Could not unpin it.", async () => {
      const r = await pinSpaceAction(spaceId, next);
      if (r.error) throw new Error(r.error);
      toast(next ? "Pinned to your sidebar." : "Unpinned from your sidebar.");
      router.refresh();
    }, () => setPinned(!next));
  };
  const { field, pick } = useUpload({ label: "Upload a file", spaceId });
  const icon = (node: React.ReactNode) => <span className="fx-menu-icon">{node}</span>;
  return (
    <div className="lib-space-actions">
      {canEdit && field}
      <Menu>
        <MenuTrigger className="fx-btn" aria-label="More for this space">
          <MoreIcon size={16} />
          More
        </MenuTrigger>
        <MenuContent align="end">
          {canEdit && (
            <>
              <MenuItem onSelect={pick}>
                {icon(<UploadIcon size={16} />)}
                Upload a file
              </MenuItem>
              <MenuItem onSelect={() => setMaking("folder")}>
                {icon(<FolderPlusIcon />)}
                New folder
              </MenuItem>
              <MenuItem onSelect={() => setMaking("artifact")}>
                {icon(<ArtifactIcon />)}
                New interactive page
              </MenuItem>
              <MenuSeparator />
            </>
          )}
          {pin && (
            <MenuItem onSelect={() => void setPin(!pinned)}>
              {icon(<PinIcon size={16} filled={pinned} />)}
              {pinned ? "Unpin from your sidebar" : "Pin to your sidebar"}
            </MenuItem>
          )}
          <MenuItem asChild>
            <Link href={`/trash?space=${encodeURIComponent(slug)}`}>
              {icon(<TrashIcon />)}
              {MORE_WORDS.trash}
            </Link>
          </MenuItem>
          <MenuItem asChild>
            <a href={vaultHref(spaceId)} download title="A zip of its pages as Markdown files. It opens in any editor, and as an Obsidian vault.">
              {icon(<DownloadIcon />)}
              {MORE_WORDS.download}
            </a>
          </MenuItem>
          <MenuSeparator />
          <MenuItem asChild>
            <Link href={`/s/${slug}/settings`}>
              {icon(<SettingsIcon />)}
              {MORE_WORDS.settings}
            </Link>
          </MenuItem>
          {closing && (
            <>
              <MenuSeparator />
              {!closing.archived && (
                <MenuItem onSelect={() => setEnding("archive")}>
                  {icon(<Icon name="archive" />)}
                  {MORE_WORDS.archive}
                </MenuItem>
              )}
              <MenuItem tone="danger" onSelect={() => setEnding("delete")}>
                {icon(<TrashIcon />)}
                {MORE_WORDS.remove}
              </MenuItem>
            </>
          )}
        </MenuContent>
      </Menu>
      {closing && <SpaceClosingDialog space={{ id: spaceId, name: closing.name, typePlural: closing.typePlural }} mode={ending} onModeChange={setEnding} onClose={() => setEnding(null)} afterDelete={closing.afterDelete} trashDays={closing.trashDays} />}
      {canEdit && <NewPageDialog spaceId={spaceId} />}
      {making && <NewPageDialog spaceId={spaceId} folder={making === "folder"} artifact={making === "artifact"} open onOpenChange={(open) => !open && setMaking(null)} />}
    </div>
  );
}
