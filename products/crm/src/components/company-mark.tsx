"use client";

import { useState } from "react";
import { initialsOf } from "@codefox/shared/format";
import { cx } from "@/components/ui";
import { logoPixels } from "@/modules/brand-kit/logo-pixels";

interface PreparedLogo { url: string; dark: boolean }
// Repeated companies share one display crop, bounded across client navigation.
const preparedLogos = new Map<string, PreparedLogo | null>();

function prepareLogo(img: HTMLImageElement): PreparedLogo | null {
  const scale = Math.min(1, 640 / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return { url: img.src, dark: false };
  context.drawImage(img, 0, 0, canvas.width, canvas.height);
  const bounds = logoPixels(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
  if (!bounds) return null;
  const crop = document.createElement("canvas");
  crop.width = bounds.width; crop.height = bounds.height;
  const cropped = crop.getContext("2d");
  if (!cropped) return { url: img.src, dark: bounds.dark };
  cropped.drawImage(canvas, bounds.left, bounds.top, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height);
  return { url: crop.toDataURL("image/png"), dark: bounds.dark };
}

/** Stored artwork is cropped for display; white marks keep their own colours on ink. */
export function CompanyMark({ name, image, size = "sm" }: {
  name: string;
  image?: string | null;
  size?: "xs" | "sm" | "md";
}) {
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<{ source: string; logo: PreparedLogo | null } | null>(null);
  const logo = prepared && prepared.source === image ? prepared.logo : undefined;
  const failed = image === failedImage || logo === null;

  function loaded(node: HTMLImageElement) {
    if (!image || prepared?.source === image || !image.startsWith("data:image/")) return;
    // Embedded brand-kit images can be inspected without a cross-origin fetch.
    // Remote-only logos retain the original and the normal image error fallback.
    let result = preparedLogos.get(image);
    if (!preparedLogos.has(image)) {
      try { result = prepareLogo(node); }
      catch { result = { url: image, dark: false }; }
      if (preparedLogos.size >= 64) preparedLogos.delete(preparedLogos.keys().next().value!);
      preparedLogos.set(image, result ?? null);
    }
    setPrepared({ source: image, logo: result ?? null });
  }

  return (
    <span aria-hidden="true" data-company-mark data-logo-surface={logo?.dark ? "dark" : "light"}
      className={cx("inline-flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-border font-semibold text-muted-foreground",
        logo?.dark ? "bg-[var(--brand-fennec-ink-light)]" : "bg-[var(--brand-fennec-surface-light)]",
        size === "xs" ? "size-5 text-[9px]" : size === "md" ? "h-10 w-14 text-xs" : "size-8 text-[11px]")}>
      {image && !failed ? <img src={logo?.url ?? image} alt="" loading="lazy"
        // Brandfetch serves a logo only to a page that names its origin (its terms); nobody else is told.
        referrerPolicy={image.startsWith("https://cdn.brandfetch.io/") ? "origin" : "no-referrer"}
        ref={(node) => {
          if (!node?.complete) return;
          if (node.naturalWidth === 0) setFailedImage(image);
          else loaded(node);
        }} onLoad={(event) => loaded(event.currentTarget)}
        onError={() => setFailedImage(image)} className="h-full w-full object-contain p-1" /> : initialsOf(name)}
    </span>
  );
}
