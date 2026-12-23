"use client";

import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import { Popover, PopoverContent, PopoverTrigger } from "@/packages/brand/react/Popover";
import { useState } from "react";
import { CropPicture, type CroppedPicture } from "./CropPicture";

export interface PostPicture {
  imageId: string;
  alt: string;
  width: number;
  height: number;
}

/** Cropping puts a new picture in its place, the alt text kept. */
export function PostPictures<T extends PostPicture>({ pictures, srcOf, onChange, onCropped }: { pictures: readonly T[]; srcOf: (imageId: string) => string | null; onChange: (next: T[]) => void; onCropped?: (from: string, image: CroppedPicture) => void }) {
  const n = pictures.length;
  const [cropping, setCropping] = useState<string | null>(null);
  const crop = pictures.find((p) => p.imageId === cropping) ?? null;
  const cropSrc = crop ? srcOf(crop.imageId) : null;
  const move = (from: number, to: number) => {
    const next = [...pictures];
    const [it] = next.splice(from, 1);
    next.splice(to, 0, it!);
    onChange(next);
  };
  return (
    <ul className="growth-cmp-pictures" data-count={Math.min(n, 4)} aria-label="Pictures, in order">
      {pictures.map((m, i) => {
        const src = srcOf(m.imageId);
        const nth = n > 1 ? ` ${i + 1}` : "";
        return (
          <li key={m.imageId} className="growth-cmp-pic" style={n === 1 && m.width && m.height ? { aspectRatio: `${m.width} / ${m.height}` } : undefined}>
            {src ? <img src={src} alt={m.alt} /> : null}
            <span className="growth-cmp-pic-tools">
              {i > 0 ? (
                <Button type="button" size="xs" variant="ghost" className="fx-btn-icon" aria-label={`Move picture${nth} earlier`} title="Earlier" onClick={() => move(i, i - 1)}>
                  <Icon name="chevron-left" size={14} />
                </Button>
              ) : null}
              {i < n - 1 ? (
                <Button type="button" size="xs" variant="ghost" className="fx-btn-icon" aria-label={`Move picture${nth} later`} title="Later" onClick={() => move(i, i + 1)}>
                  <Icon name="chevron-right" size={14} />
                </Button>
              ) : null}
              {onCropped && src && m.width && m.height ? (
                <Button type="button" size="xs" variant="ghost" className="fx-btn-icon" aria-label={`Crop picture${nth}`} title="Crop" onClick={() => setCropping(m.imageId)}>
                  <Icon name="crop" size={14} />
                </Button>
              ) : null}
              <Button type="button" size="xs" variant="ghost" className="fx-btn-icon" aria-label={`Remove picture${nth}`} title="Remove" onClick={() => onChange(pictures.filter((x) => x.imageId !== m.imageId))}>
                <Icon name="x" size={14} />
              </Button>
            </span>
            <Popover>
              <PopoverTrigger type="button" className="fx-btn fx-btn-xs growth-cmp-pic-alt" data-missing={m.alt.trim() ? undefined : ""} title={m.alt.trim() || "No alt text yet"} aria-label={`Alt text${n > 1 ? `, picture ${i + 1}` : ""}${m.alt.trim() ? "" : ", none yet"}`}>
                {m.alt.trim() ? "Alt" : "Add alt text"}
              </PopoverTrigger>
              <PopoverContent className="growth-cmp-pic-alt-pop" align="start">
                <Field label={n > 1 ? `Alt text, picture ${i + 1}` : "Alt text"} hint="What the picture shows, for people who cannot see it." required>
                  <Textarea value={m.alt} onValueChange={(v) => onChange(pictures.map((x) => (x.imageId === m.imageId ? { ...x, alt: v } : x)))} rows={2} autoGrow maxRows={8} />
                </Field>
              </PopoverContent>
            </Popover>
          </li>
        );
      })}
      {crop && cropSrc && onCropped ? (
        <CropPicture
          open
          onOpenChange={(open) => (open ? undefined : setCropping(null))}
          src={cropSrc}
          alt={crop.alt}
          width={crop.width}
          height={crop.height}
          imageId={crop.imageId}
          onCropped={(image) => onCropped(crop.imageId, image)}
        />
      ) : null}
    </ul>
  );
}
