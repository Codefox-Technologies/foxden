"use client";

import { useState } from "react";
import { File as FileIcon, FileArchive, FileAudio, FileImage, FileSpreadsheet, FileText, FileVideo, type LucideIcon } from "lucide-react";
import { fileKind, hasThumbnail, type FileKind } from "@/lib/core/files/kinds";
import type { Id } from "@/lib/core/types";

/** Never the original image. A PDF gets no page thumbnail: nothing here can draw one without running it. */
export const KIND_COLOUR: Record<FileKind, string> = { image: "indigo", pdf: "rose", doc: "sky", sheet: "moss", video: "plum", audio: "teal", file: "grey" };
const KIND_ICON: Record<FileKind, LucideIcon> = { image: FileImage, pdf: FileText, doc: FileText, sheet: FileSpreadsheet, video: FileVideo, audio: FileAudio, file: FileIcon };

export const extOf = (name: string) => (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? "").toUpperCase();

export function KindIcon({ kind, size = 24, name }: { kind: FileKind; size?: number; name?: string }) {
  const Icon = name && /\.zip$/i.test(name) ? FileArchive : KIND_ICON[kind];
  return <Icon size={size} strokeWidth={1.75} aria-hidden />;
}

export function FileThumb({ file, size = "s", className }: { file: { id: Id; name: string; contentType: string }; size?: "s" | "m" | "l"; className?: string }) {
  const kind = fileKind(file.contentType, file.name);
  const [broken, setBroken] = useState(false);
  if (hasThumbnail(file.contentType) && !broken) {
    return <img className={className ? `${className} sx-fthumb-img` : "sx-fthumb-img"} src={`/api/files/${file.id}/thumb?s=${size}`} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} />;
  }
  return (
    <span className={className ? `${className} sx-fthumb-kind` : "sx-fthumb-kind"} data-colour={KIND_COLOUR[kind]} data-kind={kind}>
      <KindIcon kind={kind} name={file.name} />
      <span className="sx-fthumb-ext">{extOf(file.name) || "FILE"}</span>
    </span>
  );
}
