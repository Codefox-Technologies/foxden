import type { PageKind } from "@/lib/db/schema";

/** What a page is at a glance: a doc, a folder (a doc that only holds pages), a file by its type, an artifact. */
export type PageGlyph = "doc" | "folder" | "pdf" | "word" | "image" | "file" | "artifact";

/** Its name for a screen reader, where the icon is all a sighted person gets. A doc is the default and says nothing. */
export const GLYPH_LABEL: Readonly<Record<PageGlyph, string | null>> = {
  doc: null,
  folder: "Folder",
  pdf: "PDF",
  word: "Word document",
  image: "Image",
  file: "File",
  artifact: "Interactive page",
};

const BY_EXTENSION: Readonly<Record<string, PageGlyph>> = {
  pdf: "pdf",
  doc: "word",
  docx: "word",
  odt: "word",
  rtf: "word",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  svg: "image",
  avif: "image",
  heic: "image",
};

/** A page's glyph from what the server knows of it: its kind, its file's name, and whether it is an empty doc holding pages. */
export function pageGlyph(page: { kind: PageKind; fileName?: string | null; folder?: boolean }): PageGlyph {
  if (page.kind === "artifact") return "artifact";
  if (page.kind === "file") return BY_EXTENSION[/\.([a-z0-9]+)$/i.exec(page.fileName ?? "")?.[1]?.toLowerCase() ?? ""] ?? "file";
  return page.folder ? "folder" : "doc";
}
