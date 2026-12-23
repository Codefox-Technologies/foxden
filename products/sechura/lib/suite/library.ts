import type { SuiteMaterial } from "@codefox/shared/contracts/suite-graph.ts";
import * as library from "@codefox/shared/suite/library-pages.ts";
import type { LibraryLink, LibraryOptions, PageReader, Unanswered } from "@codefox/shared/suite/library-pages.ts";
import { env, type Env } from "@/lib/config/env";

/** Read as the person at the screen. Sechura stores none of it, and never reads while the person is away. */
export type { LibraryLink, LibraryOptions, PageChoice, PageReader, Unanswered } from "@codefox/shared/suite/library-pages.ts";

export const PREVIEW_CHARS = 240;

/** Null: Admin is not connected, or nothing names Library's address. */
export const libraryLink = (e: Pick<Env, "CODEFOX_AUTH_ORIGIN" | "CODEFOX_AUTH_FEED_SECRET"> = env(), raw: Record<string, string | undefined> = process.env): LibraryLink | null =>
  library.libraryLink(e, raw);

export interface PageShown {
  ref: string;
  title: string;
  preview: string;
  url: string;
  at: string;
}

export const findPages = (link: LibraryLink, reader: PageReader, q: string, opts: LibraryOptions = {}) => library.findPages("sechura", link, reader, q, opts);

function previewOf(material: SuiteMaterial): string {
  let out = "";
  for (const line of material.lines) {
    const text = line.text.replace(/\s+/g, " ").trim();
    if (text) out = out ? `${out} ${text}` : text;
    if (out.length > PREVIEW_CHARS) break;
  }
  return out.length > PREVIEW_CHARS ? `${out.slice(0, PREVIEW_CHARS).trimEnd()}…` : out;
}

/** Null when this person may not see the page or it is gone; otherwise the page, or why nobody answered. */
export async function readPage(link: LibraryLink, reader: PageReader, ref: string, opts: LibraryOptions = {}): Promise<PageShown | null | Unanswered> {
  const m = await library.readPage("sechura", link, reader, ref, opts);
  return m && typeof m === "object" ? { ref: m.ref, title: m.title, preview: previewOf(m), url: m.url, at: m.at } : m;
}
