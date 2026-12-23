import type { McpResourceContent, McpToolResult } from "./server.ts";

/**
 * A file as a tool result: a text block with the link, the same facts as `structuredContent`, and the bytes as an
 * embedded resource when they fit `MCP_INLINE_FILE_MAX_BYTES`. Over that they are left out and the text says so:
 * 10 MB is about 13.4 MB of base64 in one JSON answer. No imports beyond types.
 */
export const MCP_INLINE_FILE_MAX_BYTES = 10 * 1024 * 1024;

export interface McpFile {
  /**
   * Leave it out, with `size`, when storage already says the file is over the inline cap, so it is never read into
   * memory.
   */
  bytes?: Uint8Array;
  /** The size in bytes when `bytes` is left out. */
  size?: number;
  mimeType: string;
  fileName: string;
  /** Where a signed-in person opens the same file in the product, when there is such a page. */
  url?: string | null;
}

export function fileToolResult(file: McpFile, extra: Record<string, unknown> = {}): McpToolResult {
  const size = file.bytes?.length ?? file.size ?? 0;
  const inline = file.bytes !== undefined && size <= MCP_INLINE_FILE_MAX_BYTES;
  const summary: Record<string, unknown> = {
    ...extra,
    fileName: file.fileName,
    mimeType: file.mimeType,
    bytes: size,
    inline,
    ...(file.url ? { url: file.url } : {}),
  };
  const note = inline
    ? "The file is attached to this result."
    : `The file is ${Math.ceil(size / (1024 * 1024))} MB, over the ${
        MCP_INLINE_FILE_MAX_BYTES / (1024 * 1024)
      } MB that fits in a tool result, so it is not attached${file.url ? "; open the url instead" : ""}.`;
  const text = `${JSON.stringify(summary)}\n${note}`;
  if (!inline || !file.bytes) return { content: [{ type: "text", text }], structuredContent: summary };
  const resource: McpResourceContent = {
    type: "resource",
    resource: {
      uri: file.url ?? `file:///${encodeURIComponent(file.fileName)}`,
      mimeType: file.mimeType,
      blob: Buffer.from(file.bytes).toString("base64"),
    },
  };
  return { content: [{ type: "text", text }], attachments: [resource], structuredContent: summary };
}
