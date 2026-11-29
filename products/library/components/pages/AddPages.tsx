"use client";

import { useState } from "react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/packages/brand/react/Popover";
import { useUpload, UploadFile } from "@/components/files/UploadFile";
import { NewPageDialog } from "@/components/pages/NewPageForm";
import { ArtifactIcon, ChevronIcon, FolderPlusIcon, UploadIcon } from "@/components/icons";

/**
 * What goes into a space or a folder: a new page (the one primary action), a new folder and a new artifact beside
 * it, and an upload. On a phone the head keeps the primary and one menu (owner): New page, and "More ways to
 * add" beside it holding the upload, the folder and the artifact, so the head stays one line of named controls.
 */
export function AddPages({ spaceId, parentId, size, primaryLast = false }: { spaceId: string; parentId?: string; size?: "sm"; /** The canon's head order: Upload, New folder, New interactive page, then New page at the right end (den canon v9, 4.4). */ primaryLast?: boolean }) {
  const page = <NewPageDialog spaceId={spaceId} parentId={parentId} size={size} />;
  const folder = <NewPageDialog spaceId={spaceId} parentId={parentId} size={size} folder />;
  const artifact = <NewPageDialog spaceId={spaceId} parentId={parentId} size={size} artifact />;
  const upload = <UploadFile label="Upload" spaceId={spaceId} parentId={parentId} variant="secondary" size={size} icon />;
  return (
    <span className="lib-add-pages">
      <span className="lib-add-more lib-wide-only">
        {primaryLast ? (
          <>
            {upload}
            {folder}
            {artifact}
          </>
        ) : (
          <>
            {folder}
            {artifact}
            {upload}
          </>
        )}
      </span>
      {page}
      <PhoneAddMenu spaceId={spaceId} parentId={parentId} />
    </span>
  );
}

/** A phone's one menu for the rarer ways in; each opens what its own button opens on a desk. */
function PhoneAddMenu({ spaceId, parentId }: { spaceId: string; parentId?: string }) {
  const [making, setMaking] = useState<"folder" | "artifact" | null>(null);
  const { field, pick } = useUpload({ label: "Upload a file", spaceId, parentId });
  const icon = (node: React.ReactNode) => <span className="fx-menu-icon">{node}</span>;
  return (
    <span className="lib-narrow-only">
      {field}
      <Menu>
        <MenuTrigger className="fx-btn fx-btn-icon lib-add-menu" aria-label="More ways to add">
          <ChevronIcon size={16} />
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem onSelect={pick}>
            {icon(<UploadIcon size={16} />)}
            Upload
          </MenuItem>
          <MenuItem onSelect={() => setMaking("folder")}>
            {icon(<FolderPlusIcon />)}
            New folder
          </MenuItem>
          <MenuItem onSelect={() => setMaking("artifact")}>
            {icon(<ArtifactIcon />)}
            New interactive page
          </MenuItem>
        </MenuContent>
      </Menu>
      {making && <NewPageDialog spaceId={spaceId} parentId={parentId} folder={making === "folder"} artifact={making === "artifact"} open onOpenChange={(open) => !open && setMaking(null)} />}
    </span>
  );
}
