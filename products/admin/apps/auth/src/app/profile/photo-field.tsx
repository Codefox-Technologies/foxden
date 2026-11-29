"use client";

import { useRef, useState } from "react";
import { ImageUpload } from "@brand/react/FileDrop";

/** The side of the square every uploaded photo is shrunk to: sharp on a retina avatar, small enough to store. */
export const PHOTO_SIDE = 512;

/**
 * Shrink any photo a person picks (a 12 MB phone picture included) to a centred `PHOTO_SIDE` square, as WebP, or
 * JPEG where the browser cannot write WebP. Done here so the upload is small and the server never decodes an image.
 */
export async function squarePhoto(file: File, side = PHOTO_SIDE): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const crop = Math.min(bitmap.width, bitmap.height);
  const size = Math.min(side, crop);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot resize images.");
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, (bitmap.width - crop) / 2, (bitmap.height - crop) / 2, crop, crop, 0, 0, size, size);
  bitmap.close();
  const encode = (type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.86));
  const blob = (await encode("image/webp").then((b) => (b?.type === "image/webp" ? b : null))) ?? (await encode("image/jpeg"));
  if (!blob) throw new Error("This browser cannot resize images.");
  return new File([blob], blob.type === "image/webp" ? "photo.webp" : "photo.jpg", { type: blob.type });
}

/**
 * The photo picker on the profile page: the library's round image picker for choosing and previewing, and a hidden
 * file input that carries the shrunk photo in the form. Mounted with the saved photo's address as its key, so a
 * save starts it afresh.
 */
export function PhotoField({ current }: { current: string | null }) {
  const carrier = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState<File | string | null>(current);
  const [problem, setProblem] = useState<string | null>(null);

  async function choose(file: File | null) {
    setProblem(null);
    const input = carrier.current;
    if (!input) return;
    if (!file) {
      setValue(current);
      input.value = "";
      return;
    }
    try {
      const small = await squarePhoto(file);
      const transfer = new DataTransfer();
      transfer.items.add(small);
      input.files = transfer.files;
      setValue(small);
    } catch (error) {
      input.value = "";
      setValue(current);
      setProblem(error instanceof Error && error.message ? error.message : "That image could not be read. Try a PNG or JPEG.");
    }
  }

  return (
    <div className="grid gap-2">
      <ImageUpload shape="round" label="Drop, paste or choose a photo" accept="image/png,image/jpeg,image/webp,image/heic,image/heif,image/gif" value={value} onValueChange={(file) => void choose(file)} />
      <input ref={carrier} type="file" name="photo" accept="image/webp,image/jpeg" hidden tabIndex={-1} aria-hidden />
      {problem && <p className="fx-form-error" role="alert">{problem}</p>}
    </div>
  );
}
