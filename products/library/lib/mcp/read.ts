import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { findSection, outlineOf, sectionSummary } from "@/lib/doc/sections";
import { readProperties } from "@/lib/doc/front-matter";
import type { McpCtx } from "./auth";
import { int, json, refuse, type Tool } from "./answer";
import { noteUntrusted } from "./held";
import type { UntrustedSource } from "@/lib/db/schema";

/**
 * Cheap reads (design §12, release 3): `read_page`'s modes, which answer a part of a page's text instead of a window
 * of all of it, and `read_pages`, several pages in one call. Both go through `read_page` itself, so what a caller may
 * read, and what an agent never reads (§16.4), is decided in one place.
 *
 * - `outline`: the headings, each with its anchor id, level, path, line, offset and size in characters, and no text.
 * - `section`: one section, its heading and everything under it, by id or heading path (lib/doc/sections.ts),
 *   windowed by offset and limit like the whole text.
 * - `front_matter`: the properties block, as written and parsed (`readProperties`, release 5).
 * - `concise`: the text with only what an edit needs about the page.
 */

export const READ_MODES = ["full", "outline", "section", "front_matter", "concise"] as const;
export type ReadMode = (typeof READ_MODES)[number];
export interface ModeAsked {
  mode: ReadMode;
  section: string | null;
}

export const modeParams = {
  mode: {
    type: "string",
    enum: [...READ_MODES],
    description:
      'What of the text to answer: "full" (default), "outline" (the headings, with ids, sizes and offsets, and no text), "section" (one section, with section), "front_matter" (the properties only), or "concise" (the text, less about the page).',
  },
  section: { type: "string", description: 'mode "section": an id from the outline, or a heading path such as "Plan > Risks".' },
} as const;

/** The mode asked for, or the sentence saying what is wrong. `section` alone means mode "section". */
export function readModeOf(args: Record<string, unknown>): ModeAsked | string {
  const raw = args.mode ?? null;
  if (raw !== null && (typeof raw !== "string" || !(READ_MODES as readonly string[]).includes(raw))) return `mode is one of ${READ_MODES.join(", ")}.`;
  const section = typeof args.section === "string" ? args.section.trim() || null : null;
  if (args.section !== undefined && args.section !== null && !section) return 'section names a section: an id from the outline, or a heading path such as "Plan > Risks".';
  const mode = (raw ?? (section ? "section" : "full")) as ReadMode;
  if (mode === "section" && !section) return 'mode "section" reads one section: send section, an id from the outline or a heading path such as "Plan > Risks".';
  if (section && mode !== "section") return `section goes with mode "section", not "${mode}".`;
  return { mode, section };
}

const windowOf = (text: string, w: { offset: number; limit: number }) => {
  const from = Math.min(w.offset, text.length);
  const to = Math.min(text.length, from + w.limit);
  return { text: text.slice(from, to), offset: from, total_chars: text.length, next_offset: to < text.length ? to : null };
};

/** What a mode answers in place of the whole text's window, or its refusal (a section the page does not have). */
export function modeFields(asked: ModeAsked, text: string, w: { offset: number; limit: number }): Record<string, unknown> | { refused: McpToolResult } {
  if (asked.mode === "full" || asked.mode === "concise") return windowOf(text, w);
  const outline = outlineOf(text);
  if (asked.mode === "outline") return { total_chars: text.length, front_matter_chars: outline.frontMatter?.end ?? 0, outline: outline.sections.map(sectionSummary) };
  if (asked.mode === "front_matter") {
    const source = outline.frontMatter ? text.slice(0, outline.frontMatter.end) : null;
    return { front_matter: source, properties: readProperties(text), total_chars: text.length };
  }
  const found = findSection(outline, asked.section!);
  if (!found.ok) {
    return {
      refused:
        found.reason === "several-sections"
          ? refuse(found.reason, `"${asked.section}" names ${found.candidates.length} sections: name one by its id, or by its heading path.`, { section: asked.section, candidates: found.candidates.map(sectionSummary) })
          : refuse(found.reason, `This page has no section "${asked.section}". Its sections are in outline: name one by its id or its heading path.`, { section: asked.section, outline: outline.sections.map(sectionSummary) }),
    };
  }
  const s = found.section;
  return { section: sectionSummary(s), ...windowOf(text.slice(s.offset, s.end), w) };
}

/** What "concise" keeps of a page's head: what an edit needs, and what it must not miss (client_meta, the trash, a mirror). */
export function conciseHead(head: Record<string, unknown>): Record<string, unknown> {
  const version = head.version as { number?: number } | null | undefined;
  return {
    page_id: head.page_id,
    title: head.title,
    latest_version: head.latest_version,
    version: version?.number ?? null,
    ...(head.client_meta ? { client_meta: head.client_meta } : {}),
    ...(head.trashed ? { trashed: true } : {}),
    ...(head.mirrored_from ? { mirrored_from: head.mirrored_from } : {}),
  };
}

export const MAX_READ_PAGES = 20;
export const PAGES_DEFAULT_LIMIT = 5_000;
export const PAGES_MAX_LIMIT = 20_000;
/** The most text one `read_pages` answer carries: each page's window shrinks to share it. */
export const PAGES_TOTAL_CHARS = 100_000;
const PAGES_MODES = READ_MODES.filter((m) => m !== "section");

/** `read_pages`: `read_page` for each page, in one call, with the caller's own rights for each. */
export function readPagesTool(readPage: Tool): Tool {
  return {
    def: {
      name: "read_pages",
      title: "Read several pages",
      description:
        `Several pages in one call (up to ${MAX_READ_PAGES}): each answered as read_page answers it, with the same rights, from its latest version. ` +
        `mode is read_page's (not section); each page's text is windowed to limit characters (default ${PAGES_DEFAULT_LIMIT}), less when the pages together would pass ${PAGES_TOTAL_CHARS}; ` +
        "next_offset says where read_page goes on. A page you cannot open is answered not-found in its place.",
      inputSchema: {
        type: "object",
        properties: {
          page_ids: { type: "array", minItems: 1, maxItems: MAX_READ_PAGES, items: { type: "string" }, description: "The pages' ids (list_pages, search)." },
          mode: { ...modeParams.mode, enum: [...PAGES_MODES], description: 'As read_page\'s: "full" (default), "outline", "front_matter" or "concise".' },
          limit: { type: "integer", minimum: 1, maximum: PAGES_MAX_LIMIT, description: `Characters of each page's text (default ${PAGES_DEFAULT_LIMIT}).` },
        },
        required: ["page_ids"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handler: async (ctx: McpCtx, args) => {
      const raw = args.page_ids;
      if (!Array.isArray(raw) || !raw.length || raw.some((id) => typeof id !== "string" || !id)) return refuse("invalid-argument", `page_ids is a list of 1 to ${MAX_READ_PAGES} page ids.`);
      const ids = [...new Set(raw as string[])];
      if (ids.length > MAX_READ_PAGES) return refuse("invalid-argument", `At most ${MAX_READ_PAGES} pages a call: read the rest in another.`);
      const mode = args.mode ?? "full";
      if (typeof mode !== "string" || !(PAGES_MODES as readonly string[]).includes(mode)) return refuse("invalid-argument", `mode is one of ${PAGES_MODES.join(", ")}.`);
      const limit = int(args.limit, "limit", { min: 1, max: PAGES_MAX_LIMIT, fallback: PAGES_DEFAULT_LIMIT });
      if (typeof limit === "string") return refuse("invalid-argument", limit);
      const each = Math.max(1, Math.min(limit as number, Math.floor(PAGES_TOTAL_CHARS / ids.length)));
      const pages: Record<string, unknown>[] = [];
      // One after another: a call is at most twenty reads, and a burst of them is the pool's, not this caller's.
      for (const id of ids) {
        const r = await readPage.handler(ctx, { page_id: id, mode, limit: each });
        const data = (r.structuredContent ?? {}) as Record<string, unknown>;
        pages.push(r.isError ? { page_id: id, ...data } : data);
      }
      // Release 2's reminder that outside text is data, once after the pages, where any of them is (as read_page adds it).
      const outside = pages.find((p) => p.untrusted_source)?.untrusted_source as UntrustedSource | undefined;
      return noteUntrusted(json({ pages, limit_per_page: each }), outside);
    },
  };
}
