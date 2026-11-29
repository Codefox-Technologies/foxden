"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/packages/brand/react/Popover";
import { ArtifactIcon, CheckCircleIcon, DownloadIcon, FolderPlusIcon, HistoryIcon, MoreIcon, PinIcon, SettingsIcon, ShelfIcon, TrashIcon, UploadIcon } from "@/components/icons";
import { Icon } from "@/packages/brand/react/icons";
import { SpaceClosingDialog, type ClosingMode } from "./SpaceClosing";
import { toast } from "@/packages/brand/react/toast-store";
import { orToast } from "@/components/settings/saved";
import { pinSpaceAction } from "@/app/(app)/spaces/actions";
import { useUpload } from "@/components/files/UploadFile";
import { NewPageDialog } from "@/components/pages/NewPageForm";

/** Where a space's download is served: a zip of its pages as Markdown files, which opens as an Obsidian vault (anyone who reads the space may take one: lib/export/vault.ts). */
export const vaultHref = (spaceId: string) => `/api/export/vault?space=${encodeURIComponent(spaceId)}`;

/**
 * What a space's More menu calls each thing it leads to, named for what the person gets (owner: "Index,
 * log and checks" and "Download as an Obsidian vault" read as jargon). The download is a zip of the space's pages as
 * Markdown files; that it opens as an Obsidian vault is said where someone looks for it, not on the button.
 */
export const MORE_WORDS = {
  // Named as the page it opens is headed ("A summary of every page" opened "Page summaries").
  summaries: "Page summaries",
  history: "History of changes",
  tidy: "Things to tidy",
  trash: "Trash",
  download: "Download all pages",
  settings: "People and settings",
  archive: "Archive this space",
  remove: "Delete this space",
} as const;

/**
 * A space's header controls (owner: eleven buttons, five of them unnamed icons, read as fiddly): the one
 * primary action, a new page, and one More menu holding the rest by name. The rarer ways to add (an upload, a folder,
 * an interactive page) come first in it for a person who may write here; then its pin to the sidebar (where its type
 * shows pins first), what the space keeps about itself, each named for what it gives (a summary of every page, the
 * history of changes, the things to tidy: "Index, log and checks" read as jargon), its trash, a download of
 * all its pages and its people and settings. Last, for its managers, archiving and deleting it (0094), each behind a
 * confirm that says what stays and what goes. A person who cannot write here gets the menu's second half only.
 */
export function SpaceActions({ spaceId, slug, canEdit, pin, closing }: { spaceId: string; slug: string; canEdit: boolean; /** Whether it is pinned to this person's sidebar, where its type's section shows pins first (0043); left out where pins do nothing. */ pin?: { pinned: boolean }; /** For its managers: what its confirm names, whether it is archived already, and where they go once it is deleted. */ closing?: { name: string; typePlural: string | null; archived: boolean; afterDelete: string; trashDays: number } }) {
  const router = useRouter();
  const [making, setMaking] = useState<"folder" | "artifact" | null>(null);
  const [pinned, setPinned] = useState(pin?.pinned ?? false);
  const [ending, setEnding] = useState<ClosingMode | null>(null);
  const setPin = async (next: boolean) => {
    setPinned(next);
    // A throw (offline, a 500) is a refusal too: the pin goes back and says so.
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
            <Link href={`/s/${slug}/contents`}>
              {icon(<ShelfIcon />)}
              {MORE_WORDS.summaries}
            </Link>
          </MenuItem>
          <MenuItem asChild>
            <Link href={`/s/${slug}/contents?view=log`}>
              {icon(<HistoryIcon />)}
              {MORE_WORDS.history}
            </Link>
          </MenuItem>
          <MenuItem asChild>
            <Link href={`/s/${slug}/contents?view=checks`}>
              {icon(<CheckCircleIcon />)}
              {MORE_WORDS.tidy}
            </Link>
          </MenuItem>
          <MenuItem asChild>
            <Link href={`/s/${slug}/trash`}>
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
            <Link href={`/s/${slug}/settings/people`}>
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
