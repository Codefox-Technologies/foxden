/**
 * An image's width in the page's Markdown, as the attribute other tools write after an image:
 * `![alt](src){width=small}`. An image nobody sized is written plain. The width is a share of the column
 * with a cap (components/editor/PageEditor.module.css, lib/render/print.css).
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

export const imageSizeMarkdown = (size: unknown): string => (isImageSize(size) ? `{width=${size}}` : "");
