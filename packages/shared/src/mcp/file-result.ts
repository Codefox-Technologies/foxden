import type { McpResourceContent, McpToolResult } from "./server.ts";

/**
 * A file as a tool result, the same in every product: a text block saying
 * what the file is (and the link a person can open), the same facts as
 * `structuredContent`, and the bytes themselves as an MCP embedded resource
 * (`attachments`, which `toWireResult` writes after the text) when they fit. A client that understands resources hands the model the file
 * (a PDF it can read, a CSV it can parse); one that does not still gets the
 * text and the link.
 *
 * Over `MCP_INLINE_FILE_MAX_BYTES` the bytes are left out and the text says
 * so: 10 MB is about 13.4 MB of base64 in one JSON answer, which is already
 * more than most clients keep. The link still works.
 *
 * Pure, no imports beyond types: Pulse's API reaches it through its
 * packages/shared symlink.
 */
export const MCP_INLINE_FILE_MAX_BYTES = 10 * 1024 * 1024;

export interface McpFile {
  /**
   * The file's bytes. Leave them out, with `size`, when the product can tell
   * from storage that the file is over the inline cap: it is then never read
   * into memory just to be left out.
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
