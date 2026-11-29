/**
 * How wide an image in a page is drawn, where its editor chose: small, medium or full. Markdown has nowhere to say
 * it, so the page's Markdown carries it as the attribute other tools write after an image (Pandoc, kramdown,
 * markdown-it-attrs):
 *
 *     ![Sales by month](/api/pages/pge_1/images/abc…){width=small}
 *
 * An image nobody sized is written as plain `![alt](src)`, exactly as before, so no page changes by this. A reader
 * that does not know the attribute shows the image at its own size with the braces as text after it; nothing is lost.
 * The words, not a number: the page says what its author meant, and each place that draws it (the page, a room, a
 * print) decides what that is there. The width is a share of the column with a cap, so on a phone a small image is
 * never wider than the screen and a full one fits it (components/editor/PageEditor.module.css, lib/render/print.css).
 */
export const IMAGE_SIZES = ["small", "medium", "full"] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];

export const IMAGE_SIZE_WORDS: Record<ImageSize, string> = { small: "Small", medium: "Medium", full: "Full width" };

export const isImageSize = (v: unknown): v is ImageSize => (IMAGE_SIZES as readonly unknown[]).includes(v);

/** `{width=small}` at the start of `text`, as it stands right after an image: the size and how many characters say it, or null. */
export function imageSizeAt(text: string): { size: ImageSize; length: number } | null {
  const m = /^\{width=(small|medium|full)\}/.exec(text);
  return m ? { size: m[1] as ImageSize, length: m[0].length } : null;
}

/** What follows an image in Markdown for this size: nothing for an image nobody sized. */
export const imageSizeMarkdown = (size: unknown): string => (isImageSize(size) ? `{width=${size}}` : "");
