/**
 * Content as files for the gateway's shell, reached through the tool endpoint with five more methods (`files/*`).
 * - Each verb runs through `runToolCall` as a tool does: the gate, the confirm echo, the refusal check and one
 * audit event, `files.<path>.<verb>`, with the name, outcome and sizes, never the text.
 * - A write saves a draft. It never publishes, sends or deletes for good. What has no draft applies at once, and
 * the README must say so. A hold on an agent's changes applies to a write too.
 * - A changed file is never overwritten: compare `revision` in the statement that saves, and answer `conflict`.
 * - Reading then writing the same text saves nothing.
 */
import type { McpToolDef, McpToolResult, McpToolset } from "./server.ts";
import { errorResult } from "./tool-kit.ts";

/** The most one file may hold, in bytes of UTF-8. */
export const FILE_TEXT_MAX_BYTES = 1_000_000;
/** The most entries one page of a listing may hold; a folder with more answers `nextCursor`. */
export const FILE_LIST_MAX = 500;

export interface FileEntry {
  /** The file's name without the folder's extension: `contact` for `contact.yaml`. */
  name: string;
  title: string;
  /** Where it stands, in the product's own word: `draft`, `published`, `archived`. */
  state: string | null;
  /** ISO 8601. */
  updatedAt: string | null;
  revision: string;
}

export interface FileProblem {
  /** Where in the file, as a person reads it: `fields.2.type`. Empty for the file as a whole. */
  path: string;
  /** From 1. */
  line?: number;
  message: string;
}

type FileRefusalCode = "conflict" | "invalid" | "refused";

export type FileWrite =
  /** `name` is the one it was saved under. `notes` tell the writer what did not go without saying ("saved as a draft; publish_form puts it live"). */
  | { ok: true; name: string; revision: string; notes: string[] }
  | { ok: false; code: FileRefusalCode; problems: FileProblem[] };

/** A write that saved nothing, and why: a problem with its place, or words about the file as a whole. */
export const refuseWrite = (code: FileRefusalCode, ...problems: Array<string | FileProblem>): FileWrite => ({
  ok: false,
  code,
  problems: problems.map((p) => (typeof p === "string" ? { path: "", message: p } : p)),
});

export interface ToolFolder<Ctx> {
  /** One lower-case word, `forms`: the folder's name in the shell and in `files.<path>.<verb>`. */
  path: string;
  /** What each file's name ends in: `.yaml`, `.md`. The gateway adds and takes it off; the product never sees it. */
  ext: string;
  title: string;
  /** The folder's README.md: what a file here is, its format, and one full example that saves as it stands. */
  readme: string;
  /** Whether this person has the folder at all. Absent, everyone the product lets in has it. Not a gate on one file. */
  visible?: (ctx: Ctx) => boolean;
  list(ctx: Ctx, query: { cursor: string | null; query: string | null }): Promise<{ entries: FileEntry[]; nextCursor: string | null }>;
  /** Null when there is no such file, or none this person may see: the two read the same. */
  read(ctx: Ctx, name: string): Promise<{ text: string; revision: string } | null>;
  write(ctx: Ctx, name: string, text: string, at: { revision: string | null }): Promise<FileWrite>;
  /** Absent, nothing here can be deleted as a file. `revision` is the one that was read, checked in the statement that deletes; null deletes what is there. It asks for `confirm` (the name again), as a destructive tool does. */
  remove?(ctx: Ctx, name: string, at: { revision: string | null }): Promise<{ ok: true } | { ok: false; code: "not_found" | "refused"; message: string }>;
}

export const FILE_VERBS = ["list", "read", "write", "remove"] as const;
type FileVerb = (typeof FILE_VERBS)[number];

export interface FolderListing {
  path: string;
  ext: string;
  title: string;
  readme: string;
  verbs: FileVerb[];
}

/** A file verb's name for the audit, directives and the parity map. */
export const fileVerbName = (path: string, verb: FileVerb): string => `files.${path}.${verb}`;

const verbsOf = (folder: { remove?: unknown }): FileVerb[] => FILE_VERBS.filter((v) => v !== "remove" || folder.remove !== undefined);

/** A name a file can have: letters, digits, dot, dash and underscore, 120 at most. No slash, and no leading dot. */
export const isFileName = (name: unknown): name is string => typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(name);

/** A name as words, for a new file whose text gives none: `open-day` is "Open day". */
export const titleFromFile = (name: string): string => {
  const said = name.replace(/[-_.]+/g, " ").trim();
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}`;
};

/** Why a text cannot be stored at all, whatever the format: too large, not text. */
export function fileTextProblem(text: string): string | null {
  if (text.includes("\0") || !text.isWellFormed()) return "The file is not plain UTF-8 text.";
  if (new TextEncoder().encode(text).length > FILE_TEXT_MAX_BYTES) return `The file is larger than ${FILE_TEXT_MAX_BYTES / 1_000_000} MB.`;
  return null;
}

export function listFolders<Ctx>(ctx: Ctx, folders: readonly ToolFolder<Ctx>[]): FolderListing[] {
  return folders
    .filter((f) => f.visible?.(ctx) ?? true)
    .map((f) => ({ path: f.path, ext: f.ext, title: f.title, readme: f.readme, verbs: verbsOf(f) }));
}

/** A file answer travels as data alone; a refusal by the gate, the rail or `confirm` is words (`content`), as a tool's is. */
const data = (payload: object, isError = false): McpToolResult => ({
  content: [],
  structuredContent: payload as Record<string, unknown>,
  ...(isError ? { isError: true } : {}),
});

const optional = (v: unknown, max: number): string | null => (typeof v === "string" && v !== "" ? v.slice(0, max) : null);

const invalid = (message: string): McpToolResult => data({ ok: false, code: "invalid", problems: [{ path: "", message }] } satisfies FileWrite, true);

/**
 * One folder's verbs as tools, so a file read or write takes the path a tool call does. Never in `tools/list`. A
 * product whose `authorizeCall` looks its definition up by name must answer these names too.
 */
export function folderTools<Ctx>(folder: ToolFolder<Ctx>): McpToolset<Ctx> {
  const def = (verb: FileVerb, annotations: McpToolDef["annotations"], more: Partial<McpToolDef> = {}): McpToolDef => ({
    name: fileVerbName(folder.path, verb),
    description: `${folder.title}: ${verb}`,
    inputSchema: { type: "object" },
    annotations: { openWorldHint: false, ...annotations },
    ...more,
  });
  const named = (args: Record<string, unknown>) => (isFileName(args.name) ? args.name : null);
  const badName = `A file here is named with letters, digits, dot, dash and underscore, and ends in ${folder.ext}.`;
  const tools: McpToolset<Ctx> = [
    {
      def: def("list", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }),
      handler: async (ctx, args) => {
        const page = await folder.list(ctx, { cursor: optional(args.cursor, 500), query: optional(args.query, 200) });
        return data({ entries: page.entries.slice(0, FILE_LIST_MAX), nextCursor: page.nextCursor });
      },
    },
    {
      def: def("read", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }),
      handler: async (ctx, args) => {
        const name = named(args);
        const file = name ? await folder.read(ctx, name) : null;
        return file ? data({ ok: true, text: file.text, revision: file.revision }) : data({ ok: false, code: "not_found" }, true);
      },
    },
    {
      // Not destructive: the revision is what stops an overwrite of something the writer has not read.
      def: def("write", { readOnlyHint: false, destructiveHint: false, idempotentHint: true }),
      handler: async (ctx, args) => {
        const name = named(args);
        if (!name) return invalid(badName);
        if (typeof args.text !== "string") return invalid("A write needs the file's whole text.");
        if (args.revision !== null && (typeof args.revision !== "string" || args.revision === "")) {
          return invalid("A write needs the revision that was read, or null for a new file.");
        }
        const unfit = fileTextProblem(args.text);
        if (unfit) return invalid(unfit);
        const saved = await folder.write(ctx, name, args.text, { revision: args.revision });
        return data(saved, !saved.ok);
      },
    },
  ];
  if (folder.remove) {
    tools.push({
      def: def("remove", { readOnlyHint: false, destructiveHint: true, idempotentHint: true }, { confirm: { arg: "name" } }),
      handler: async (ctx, args) => {
        const name = named(args);
        if (!name) return errorResult(badName);
        const gone = await folder.remove!(ctx, name, { revision: optional(args.revision, 500) });
        return data(gone, !gone.ok);
      },
    });
  }
  return tools;
}
