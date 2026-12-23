"use client";

import { useState } from "react";
import { File, FileAudio, FileSpreadsheet, FileText, FileVideo, ImageOff } from "lucide-react";
import type { CardSize, CoverFit } from "@/lib/core/views/types";
import type { Cover, CoverKind } from "@/lib/ui/covers";
import "./gallery.css";

/** A card with no cover renders nothing here: no grey placeholder. */
const ICONS: Record<Exclude<CoverKind, "image">, typeof File> = { pdf: FileText, doc: FileText, sheet: FileSpreadsheet, video: FileVideo, audio: FileAudio, file: File };

export const thumbUrl = (fileId: string, size: CardSize) => `/api/files/${fileId}/thumb?s=${size}`;

export function CardCover({ cover, size, fit }: { cover: Cover; size: CardSize; fit: CoverFit }) {
  const [broken, setBroken] = useState(false);
  if (cover.kind === "image" && !broken) {
    return (
      <div className="sx-cover" data-size={size} data-fit={fit}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a session-checked thumbnail, not a static asset */}
        <img src={thumbUrl(cover.fileId, size)} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} />
      </div>
    );
  }
  const Icon = cover.kind === "image" ? ImageOff : ICONS[cover.kind];
  const ext = cover.name.includes(".") ? cover.name.slice(cover.name.lastIndexOf(".") + 1).toUpperCase() : "";
  return (
    <div className="sx-cover sx-cover-file" data-size={size} data-kind={cover.kind}>
      <Icon size={24} strokeWidth={1.5} aria-hidden />
      {ext && <span className="sx-cover-ext" aria-hidden>{ext}</span>}
    </div>
  );
}
