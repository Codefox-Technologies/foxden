import { getDb } from "@/lib/db/client";
import { buildVault, type LeftOutWhy } from "@/lib/export/vault";
import { appUrl, findSpace, int, json, NOT_FOUND_SPACE, refuse, str, viewerOf, type Tool } from "./answer";

/** Files one answer carries at most, and the text of its notes: past either, it says where to go on. */
export const VAULT_FILES_MAX = 200;
const VAULT_FILES_DEFAULT = 100;
export const VAULT_CHARS_PER_ANSWER = 200_000;

const WHY: Record<LeftOutWhy, string> = {
  credential: "Its latest version may hold a password or key.",
  "not-scanned": "It has not been checked for passwords or keys.",
  purged: "Its latest version was purged.",
  "nothing-yet": "Nothing has been saved to it yet.",
};

/**
 * `export_vault` (build-phase §10 item 6): a space as an Obsidian vault, the same vault the space's
 * download on screen zips (lib/export/vault.ts), as files an agent writes into a folder: a local copy of
 * the brain to read, grep and keep beside its work. Read under the caller's own rights, as every read
 * is: a page it cannot open is never named, and a link to one keeps only its words. A file comes as its
 * page and version, its bytes through read_page, so nothing here mints a link or writes anything.
 */
export const exportVaultTool: Tool = {
  def: {
    name: "export_vault",
    title: "Export a space as an Obsidian vault",
    description:
      "A space as an Obsidian vault: the latest version of every page in it you can open, as files at folder paths, each doc as markdown with its properties as frontmatter and links in Obsidian's [[path|text]] form, " +
      "and the pages it links to in other spaces you can open. Write each file at its path under one folder and open that folder in Obsidian, or read it as a local copy. " +
      'A file page comes as page_id and version: read its bytes with read_page as "file". Pages left in Library are listed with why. A large vault comes in parts: call again with next_offset.',
    inputSchema: {
      type: "object",
      properties: {
        space: { type: "string", description: "The space's id or slug (list_spaces)." },
        offset: { type: "integer", minimum: 0, description: "The first file to return (default 0); next_offset says where the next part starts." },
        limit: { type: "integer", minimum: 1, maximum: VAULT_FILES_MAX, description: `How many files at most (default ${VAULT_FILES_DEFAULT}).` },
      },
      required: ["space"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    const offset = int(args.offset, "offset", { min: 0, fallback: 0 });
    const limit = int(args.limit, "limit", { min: 1, max: VAULT_FILES_MAX, fallback: VAULT_FILES_DEFAULT });
    for (const bad of [offset, limit]) if (typeof bad === "string") return refuse("invalid-argument", bad);
    const space = await findSpace(ctx, str(args.space));
    if (!space) return NOT_FOUND_SPACE();
    const vault = await buildVault(getDb(), viewerOf(ctx), space.id);
    if (!vault) return NOT_FOUND_SPACE();
    const from = offset as number;
    const files: Array<Record<string, unknown>> = [];
    let chars = 0;
    let at = from;
    for (; at < vault.entries.length && files.length < (limit as number); at++) {
      const e = vault.entries[at]!;
      if (e.kind === "note") {
        // One note always fits; past the budget the next answer carries the rest.
        if (files.length && chars + e.text.length > VAULT_CHARS_PER_ANSWER) break;
        chars += e.text.length;
        files.push({ path: e.path, kind: "note", page_id: e.pageId, text: e.text });
      } else files.push({ path: e.path, kind: "file", page_id: e.pageId, version: e.version, bytes: e.size, content_type: e.contentType });
    }
    const next = at < vault.entries.length ? at : null;
    return json({
      space: { id: vault.space.id, slug: vault.space.slug, name: vault.space.name },
      vault: vault.name,
      pages: vault.pages,
      other_spaces: vault.otherSpaces.map((o) => ({ name: o.name, folder: o.folder, pages: o.pages })),
      files,
      total_files: vault.entries.length,
      offset: from,
      next_offset: next,
      left_in_library: from === 0 ? vault.leftOut.map((l) => ({ path: l.path, page_id: l.pageId, why: WHY[l.why] })) : undefined,
      // A person signed in to Library downloads the same vault as one zip here.
      download_url: appUrl(`/api/export/vault?space=${encodeURIComponent(vault.space.id)}`),
      message:
        next === null
          ? "That is the whole vault. Write each file at its path under one folder; a file page's bytes come from read_page with its page_id and as \"file\"."
          : `Part of the vault: call export_vault again with offset ${next} for the rest.`,
    });
  },
};
