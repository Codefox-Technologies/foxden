"use client";

import { type ComponentProps, useState, type ReactNode } from "react";
import { PaletteItem, PaletteTiles } from "@/packages/brand/react/Builder";
import { Chip } from "@/packages/brand/react/controls";
import { FileDrop } from "@/packages/brand/react/FileDrop";
import { ImageGrid } from "@/packages/brand/react/ImageGrid";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { EmptyState } from "@/packages/brand/react/feedback";
import { toastError } from "@/packages/brand/react/Toaster";
import { BLOCK_KINDS, type BlockType } from "@/lib/design/document";
import { DRAG_TYPE } from "./editor-state";
import { PICTURE_COPY } from "@/lib/studio/words";

export const BLOCK_ICONS: Record<BlockType, IconName> = {
  heading: "heading-1",
  text: "text",
  image: "image",
  button: "mouse-pointer-click",
  quote: "text-quote",
  columns: "columns-2",
  divider: "minus",
  spacer: "chevrons-up-down",
  survey: "gauge",
  review: "star",
  referral: "handshake",
  html: "code",
};

/** A survey and a referral link stay in an email that carries one; no new one is made. */
const OFFERED = BLOCK_KINDS.filter((k) => k.type !== "survey" && k.type !== "referral");

export function BlockPalette({ where, onInsert }: { where: string; onInsert: (type: BlockType) => void }) {
  return (
    <div className="growth-palette">
      <p className="growth-muted growth-palette-where" aria-live="polite">
        {where}
      </p>
      <PaletteTiles label="Add a block">
        {OFFERED.map((kind) => (
          <PaletteItem
            key={kind.type}
            variant="tile"
            label={kind.label}
            hint={kind.about}
            icon={<Icon name={BLOCK_ICONS[kind.type]} />}
            onInsert={() => onInsert(kind.type)}
            onDragStart={(event) => {
              event.dataTransfer.setData(DRAG_TYPE, kind.type);
            }}
          />
        ))}
      </PaletteTiles>
    </div>
  );
}

export interface LibraryImage {
  id: string;
  /** `/api/public/images/<name>`. */
  src: string;
  name: string;
  width: number;
  height: number;
  /**
   * Made by the studio's picture service: the library marks it, and its description is its alt text in an
   * email.
   */
  madeByAi?: boolean;
  description?: string;
}

const ACCEPT = "image/png,image/jpeg,image/gif,image/webp";
const MAX = 5 * 1024 * 1024;

/** The picture, or what refused it. A network failure throws. */
export async function uploadPicture(file: File): Promise<LibraryImage | { error: string }> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch("/api/images", { method: "POST", body: form, credentials: "same-origin" });
  const body = (await res.json().catch(() => ({}))) as Partial<LibraryImage> & { error?: string };
  if (!res.ok || !body.src) return { error: body.error ?? "The picture could not be uploaded. Try again." };
  return body as LibraryImage;
}

export function ImageLibrary({
  images,
  onUploaded,
  onPick,
  target,
  actions,
  ideas,
  inUse,
  className,
}: {
  images: readonly LibraryImage[];
  onUploaded: (image: LibraryImage) => void;
  onPick: (image: LibraryImage) => void;
  target: string;
  actions?: ReactNode;
  ideas?: ComponentProps<typeof ImageGrid>["ideas"];
  inUse?: readonly string[];
  className?: string;
}) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string>();
  const upload = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setUploading(true);
    setError(undefined);
    try {
      const image = await uploadPicture(file);
      if ("error" in image) {
        setError(image.error);
        return;
      }
      onUploaded(image);
      onPick(image);
    } catch (err) {
      toastError("The picture could not be uploaded", err);
    } finally {
      setUploading(false);
    }
  };
  return (
    <div className={className ? `growth-stack ${className}` : "growth-stack"}>
      <FileDrop accept={ACCEPT} maxSize={MAX} label="Drop or paste a picture here" chooseLabel="Choose a picture" uploading={uploading} error={error} onFiles={(files) => void upload(files)} />
      {actions ? <div className="growth-actions">{actions}</div> : null}
      <p className="growth-muted growth-palette-where" aria-live="polite">
        {target}
      </p>
      {images.length === 0 && !ideas?.length ? (
        <EmptyState headingLevel={3} title="No pictures yet" hint={`Upload a PNG, a JPEG, a GIF or a WebP, up to 5 MB. A clean copy is kept, without the photo's location or camera.`} />
      ) : (
        <ImageGrid
          label="Your pictures"
          {...(ideas?.length ? { ideas } : {})}
          {...(inUse ? { selected: inUse } : {})}
          images={images.map((image) => ({
            id: image.id,
            src: image.src,
            label: image.description || image.name || `Picture, ${image.width} x ${image.height}`,
            detail: inUse?.includes(image.id) ? (
              "In the post"
            ) : image.madeByAi ? (
              <>
                {image.width} x {image.height}{" "}
                <Chip size="sm" tone="accent">
                  {PICTURE_COPY.chip}
                </Chip>
              </>
            ) : (
              `${image.width} x ${image.height}`
            ),
          }))}
          onPick={(picked) => onPick(images.find((image) => image.id === picked.id)!)}
        />
      )}
    </div>
  );
}
