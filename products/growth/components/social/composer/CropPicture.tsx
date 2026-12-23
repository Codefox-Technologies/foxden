"use client";

import { useRef, useState } from "react";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { CropFrame, type CropArea, type CropShape } from "@/packages/brand/react/CropFrame";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";
import { cropPictureAction } from "@/app/(app)/posts/actions";

/** Square, portrait 4:5, a link card's 1.91:1 and wide 16:9. */
export const POST_SHAPES: readonly CropShape[] = [
  { id: "1:1", label: "Square", ratio: 1 },
  { id: "4:5", label: "4:5", ratio: 4 / 5 },
  { id: "1.91:1", label: "1.91:1", ratio: 1.91 },
  { id: "16:9", label: "16:9", ratio: 16 / 9 },
];

export interface CroppedPicture {
  id: string;
  src: string;
  name: string;
  width: number;
  height: number;
  mime: string;
}

/**
 * The crop is a new picture in the library and takes the original's place in this post, with its alt
 * text; the original stays as it was.
 */
export function CropPicture({ open, onOpenChange, src, alt, width, height, imageId, onCropped }: { open: boolean; onOpenChange: (open: boolean) => void; src: string; alt: string; width: number; height: number; imageId: string; onCropped: (image: CroppedPicture) => void }) {
  const chosen = useRef<{ area: CropArea; shape: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!chosen.current) return;
    setSaving(true);
    try {
      const out = await answerOf(cropPictureAction({ imageId, area: chosen.current.area, shape: chosen.current.shape }));
      if ("error" in out) return void toast(out.error, { tone: "danger" });
      onCropped(out.image);
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>Crop the picture</DialogTitle>
        <DialogDescription>The crop is kept as a new picture with the same alt text. The original stays in your pictures.</DialogDescription>
        {open ? <CropFrame src={src} label={alt.trim() || "the picture"} width={width} height={height} shapes={POST_SHAPES} onAreaChange={(area, shape) => (chosen.current = { area, shape })} /> : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" onClick={save} loading={saving}>
            {saving ? "Cropping" : "Use this crop"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
