import { MCP_INLINE_FILE_MAX_BYTES } from "@codefox/shared/mcp/file-result.ts";
import { safeFileName } from "./file-content";
import { decodeBase64, HANDLE_PREFIX, MAX_FILE_BYTES, mb, refusalText, resourceLink, type FileStore } from "./files";

/**
 * Files move between products by handle, so their bytes never go through the model. **In** (`expandHandles`):
 * a string argument whose whole value is `foxden-file:<id>` becomes that file's bytes as base64, after an
 * ownership check. **Out** (`captureFiles`): a product's embedded resource is kept as the person's file.
 */

/** `codefox-file:` is an earlier spelling: taken, never given. */
const HANDLE = /^(?:foxden|codefox)-file:(fil_[a-z0-9]{1,60})$/;

/** One request's worth, all its calls together: a handle is never a way to make the gateway hold a gigabyte. */
const HANDLE_REQUEST_MAX_BYTES = MAX_FILE_BYTES;
/**
 * Where the product says so in its own code: a handle past it is refused from the file's size alone, before
 * its bytes are read and audited. Every other tool gets `HANDLE_REQUEST_MAX_BYTES`, and its own refusal.
 */
const HANDLE_TOOL_MAX_BYTES: Readonly<Record<string, number>> = {
  // `MAX_DOCUMENT_BYTES` in products/crm/src/modules/client-record/content.ts.
  fennec_add_document: 25 * 1024 * 1024,
  fennec_add_document_version: 25 * 1024 * 1024,
  // `MCP_MAX_PDF_BYTES` in products/corsac/lib/mcp/tools.ts.
  corsac_create_document: 21 * 1024 * 1024,
  corsac_create_template: 21 * 1024 * 1024,
  // A file travels to save_page inline, up to `MCP_INLINE_FILE_MAX_BYTES` (products/library/lib/mcp/tools.ts).
  library_save_page: MCP_INLINE_FILE_MAX_BYTES,
};

export interface HandleBudget {
  left: number;
}

export const newHandleBudget = (): HandleBudget => ({ left: HANDLE_REQUEST_MAX_BYTES });

/** 32 levels down at most. */
export function mapStrings(value: unknown, change: (text: string) => string, depth = 0): unknown {
  if (depth > 32) return value;
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, change, depth + 1));
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, change, depth + 1)]));
  return value;
}

type Expanded = { ok: true; args: Record<string, unknown>; bytes: number } | { ok: false; message: string };

/**
 * Read through the caller's own store, so another person's id is simply not found. Every handle's size is
 * checked and reserved from the metadata before any bytes are read, so a request over budget reads (and
 * audits) nothing, and concurrent calls never hold more than the budget between them.
 */
export async function expandHandles(
  args: Record<string, unknown>,
  store: FileStore,
  budget: HandleBudget,
  context: { product: string; tool: string },
): Promise<Expanded> {
  const ids = new Set<string>();
  mapStrings(args, (text) => {
    const id = HANDLE.exec(text)?.[1];
    if (id) ids.add(id);
    return text;
  });
  if (!ids.size) return { ok: true, args, bytes: 0 };
  const notFound = (id: string) =>
    `${HANDLE_PREFIX}${id} is not one of your Foxden files (it may have expired). Nothing was sent to the app; foxden files, in foxden_shell, lists yours.`;

  const ceiling = HANDLE_TOOL_MAX_BYTES[context.tool];
  let total = 0;
  for (const id of ids) {
    const meta = await store.meta(id);
    if (!meta) return { ok: false, message: notFound(id) };
    total += meta.size;
    if (ceiling !== undefined && total > ceiling) {
      return {
        ok: false,
        message:
          `${context.tool} takes a file of at most ${mb(ceiling)}, and ${ids.size > 1 ? "these files come to at least" : `${HANDLE_PREFIX}${id} is`} ` +
          `${mb(total)}. Nothing was sent to the app.`,
      };
    }
    if (total > budget.left) {
      return {
        ok: false,
        message:
          `${HANDLE_PREFIX}${id} would take this request past the ${mb(HANDLE_REQUEST_MAX_BYTES)} that handles may carry at once. ` +
          "Nothing was sent; send the calls that carry files one at a time.",
      };
    }
  }
  // Reserved in the same tick as the last check, so a concurrent call sees it before it reads.
  budget.left -= total;

  const bytes = new Map<string, Buffer>();
  for (const id of ids) {
    const found = await store.read(id, "handle", context);
    if (!found) {
      budget.left += total;
      return { ok: false, message: notFound(id) };
    }
    bytes.set(id, Buffer.from(found.bytes));
  }
  const kept = (text: string) => bytes.get(HANDLE.exec(text)?.[1] ?? "");
  const expanded = mapStrings(args, (text) => kept(text)?.toString("base64") ?? text) as Record<string, unknown>;
  // An argument named csv is the text itself, never base64.
  if (typeof args.csv === "string") expanded.csv = kept(args.csv)?.toString("utf8") ?? args.csv;
  return { ok: true, args: expanded, bytes: total };
}

/** The result's `fileName` when it has one file, else the resource URI's last segment. */
function capturedName(uri: unknown, single: boolean, structured: Record<string, unknown> | null): string {
  if (single && typeof structured?.fileName === "string") return safeFileName(structured.fileName);
  if (typeof uri === "string") {
    try {
      const last = new URL(uri).pathname.split("/").filter(Boolean).pop();
      if (last) return safeFileName(decodeURIComponent(last));
    } catch {
      // not a URL: fall through
    }
  }
  return "file";
}

/**
 * The product's own blocks are left as they are. `structuredContent` gets the id only when the tool is known
 * to declare no `outputSchema`, so a validating client never sees a field it was not promised; otherwise the
 * id goes in a text block.
 */
export async function captureFiles(
  result: unknown,
  store: FileStore,
  context: { product: string; tool: string; hasOutputSchema: () => Promise<boolean | null> },
): Promise<unknown> {
  if (typeof result !== "object" || result === null) return result;
  const r = result as { content?: unknown; structuredContent?: unknown; isError?: unknown };
  if (r.isError === true || !Array.isArray(r.content)) return result;
  const blobs = r.content.filter(
    (c): c is { type: "resource"; resource: { uri?: unknown; mimeType?: unknown; blob: string } } =>
      typeof c === "object" && c !== null && (c as { type?: unknown }).type === "resource" &&
      typeof (c as { resource?: { blob?: unknown } }).resource?.blob === "string",
  );
  if (!blobs.length) return result;
  const structured = typeof r.structuredContent === "object" && r.structuredContent !== null && !Array.isArray(r.structuredContent)
    ? (r.structuredContent as Record<string, unknown>)
    : null;
  const ids: string[] = [];
  const extra: unknown[] = [];
  for (const block of blobs) {
    const decoded = decodeBase64(block.resource.blob, MAX_FILE_BYTES);
    if (!decoded.ok) continue;
    const created = await store
      .create({
        fileName: capturedName(block.resource.uri, blobs.length === 1, structured),
        bytes: decoded.bytes,
        source: "captured",
        product: context.product,
        tool: context.tool,
        ...(typeof block.resource.mimeType === "string" ? { mimeHint: block.resource.mimeType } : {}),
      })
      .catch(() => null);
    if (created?.ok) {
      ids.push(created.file.id);
      extra.push(resourceLink(created.file));
    } else {
      extra.push({
        type: "text",
        text: `This file was not kept in your Foxden files${created && !created.ok ? `: ${refusalText(created)}` : "."}`,
      });
    }
  }
  if (!extra.length) return result;
  const out: Record<string, unknown> = { ...(result as Record<string, unknown>), content: [...r.content, ...extra] };
  if (!ids.length) return out;
  if ((await context.hasOutputSchema().catch(() => null)) === false) {
    out.structuredContent = {
      ...(structured ?? {}),
      foxden_file_id: ids[0],
      ...(ids.length > 1 ? { foxden_file_ids: ids } : {}),
    };
  } else {
    out.content = [
      ...(out.content as unknown[]),
      { type: "text", text: `Kept in your Foxden files: foxden_file_id ${ids.join(", ")}. Hand one to a tool as "${HANDLE_PREFIX}<id>".` },
    ];
  }
  return out;
}
