import { createHash } from "node:crypto";
import { slugify } from "@codefox/shared/format/slug.ts";
import { FILE_LIST_MAX, refuseWrite, titleFromFile, type FileEntry, type ToolFolder } from "@codefox/shared/mcp/files.ts";
import { formatYamlFile, parseYamlFile, type ValueIssue } from "@codefox/shared/mcp/files-yaml.ts";
import { isRefused, type Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import { stable } from "@/lib/campaigns/fingerprint";
import { getDb, type Db, type Tx } from "@/lib/db/client";
import { blockId, type Problem } from "@/lib/design/document";
import { markdownToRich, richToMarkdown, type Words } from "@/lib/design/rich-markdown";
import type { McpCtx } from "./suite-auth";

/**
 * Nothing here knows a kind of block: a kind is read from its schema, so a new one works the day it is added. Whether
 * a document is right is the document's own check and the function that saves it.
 * - A block's words are Markdown where Markdown says them exactly, else the tree as stored. Words a write leaves as
 * they were keep the stored tree.
 * - A line the schema would drop or replace without a word is refused.
 */

type Plain = Record<string, unknown>;
type Path = Array<string | number>;

const isPlain = (v: unknown): v is Plain => typeof v === "object" && v !== null && !Array.isArray(v);

interface Shape {
  _def: { typeName: string; innerType?: Shape; schema?: Shape; type?: Shape; values?: readonly string[]; value?: unknown; options?: Shape[] | Map<string, Shape>; checks?: ReadonlyArray<{ kind: string; value?: number }> };
  shape?: Record<string, Shape>;
}
type BlockSchemas = Readonly<Record<string, unknown>>;

const bare = (s: Shape): Shape => (s._def.innerType ? bare(s._def.innerType) : s._def.schema ? bare(s._def.schema) : s);
const fieldsOf = (schemas: BlockSchemas, type: unknown): Record<string, Shape> => (typeof type === "string" && Object.hasOwn(schemas, type) ? ((schemas[type] as Shape).shape ?? {}) : {});

function takes(schema: Shape): string {
  const s = bare(schema);
  switch (s._def.typeName) {
    case "ZodString": {
      const max = s._def.checks?.find((c) => c.kind === "max")?.value;
      return max ? `up to ${max} characters` : "";
    }
    case "ZodBoolean":
      return "true or false";
    case "ZodEnum":
      return s._def.values!.join(", ");
    case "ZodLiteral":
      return String(s._def.value);
    case "ZodUnion":
      return (s._def.options as Shape[]).map(takes).filter(Boolean).join(", ");
    case "ZodObject":
      return Object.keys(s.shape!).join(", ");
    default:
      return "";
  }
}

export function kindLines(kinds: ReadonlyArray<{ type: string; about: string }>, schemas: BlockSchemas): string {
  return kinds
    .map(({ type, about }) => {
      const fields = Object.entries(fieldsOf(schemas, type)).filter(([key]) => key !== "type" && key !== "id" && !(type === "html" && key !== "html" && key !== "show"));
      const words = fields.map(([key, schema]) => {
        const of = key === "content" ? "the words" : takes(schema);
        return `\`${key}\`${of ? ` (${of})` : ""}`;
      });
      return `- \`${type}\`: ${about}${words.length ? ` Takes ${words.join("; ")}.` : ""}`;
    })
    .join("\n");
}

export const WORDS_HELP = `A block's words (\`content\`) are Markdown: a blank line between paragraphs, \`- \` and \`1. \` lists, \`**bold**\`, \`*italic*\`,
\`[words](https://...)\`, and a backslash at the end of a line for a line break. Other signs,
such as \`~~\` or a backtick, stay as typed. What Markdown cannot say, such as underlined words, is shown as a tree of nodes instead: change the words in it, or write the whole of it as Markdown.`;

export const IDS_HELP = `Leave out a block's \`id\` and it gets one. One you write is 4 to 24 lower-case letters and digits. Keep the ids that are there: a \`#id\` link and the comparison of two versions
go by them. Ids of other things come from the app: \`swift list_images\` (a picture's \`src\`), \`swift list_forms\`,
\`swift list_guides\`, \`swift list_testimonials\`, \`swift list_topics\`, \`swift list_members\` (a \`userId\`).`;

/** Words are not entered. */
function mapBlocks(value: unknown, change: (block: Plain, path: Path) => Plain, path: Path = []): unknown {
  if (Array.isArray(value)) return value.map((v, i) => mapBlocks(v, change, [...path, i]));
  if (!isPlain(value)) return value;
  const inner = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === "content" ? v : mapBlocks(v, change, [...path, k])]));
  return typeof inner.type === "string" ? change(inner, path) : inner;
}

const blocksOut = (blocks: readonly unknown[], schemas: BlockSchemas): unknown =>
  mapBlocks(blocks, (block) => {
    const keys = ["type", "id", ...Object.keys(fieldsOf(schemas, block.type))].filter((k) => block[k] !== undefined);
    const kept = Object.fromEntries([...new Set([...keys, ...Object.keys(block)])].map((k) => [k, block[k]]));
    if (block.type === "html") for (const derived of ["text", "links"]) delete kept[derived]; // Read out of its html on every save.
    if (isPlain(kept.content) || Array.isArray(kept.content)) kept.content = richToMarkdown(kept.content as unknown as Words) ?? kept.content;
    return kept;
  });

/** Words that are still what the stored block's were keep its tree. */
function blocksIn(blocks: unknown, schemas: BlockSchemas, stored: readonly unknown[] = []): { blocks: unknown; issues: ValueIssue[] } {
  const issues: ValueIssue[] = [];
  const was = new Map<unknown, unknown>();
  mapBlocks(stored, (b) => (was.set(b.id, b.content), b));
  return {
    issues,
    blocks: mapBlocks(blocks, (block, path) => {
      const out: Plain = block.id === undefined ? { ...block, id: blockId() } : block;
      const schema = fieldsOf(schemas, block.type).content;
      if (!schema || (typeof block.content !== "string" && block.content !== null)) return out;
      const words = block.content ?? "";
      const before = was.get(block.id) as Words | undefined;
      if (before && richToMarkdown(before) === words) return { ...out, content: before };
      const read = markdownToRich(words, bare(schema)._def.typeName === "ZodArray" ? "line" : "tree");
      issues.push(...read.problems.map((message) => ({ path: ["blocks", ...path, "content"], message })));
      return { ...out, content: read.content };
    }),
  };
}

const under = (schema: Shape | undefined, key: string | number): Shape | undefined => {
  const s = schema && bare(schema);
  return s?._def.typeName === "ZodArray" ? s._def.type : s?.shape?.[key];
};

/** What a save would drop or replace without a word. */
function strays(given: unknown, read: unknown, schemas: BlockSchemas, schema: Shape | undefined, path: Path): ValueIssue[] {
  if (Array.isArray(given) && Array.isArray(read)) return given.flatMap((v, i) => strays(v, read[i], schemas, under(schema, i), [...path, i]));
  if (isPlain(given) && isPlain(read)) {
    const own = path.includes("content") ? [] : Object.keys(fieldsOf(schemas, given.type));
    const takesOf = own.length ? own : Object.keys(read);
    return Object.entries(given).flatMap(([key, v]) => {
      if (given.type === "html" && key === "html") return []; // Cleaned on purpose; the kind's check says what that took out.
      if (Object.hasOwn(read, key)) return strays(v, read[key], schemas, under(schema, key), [...path, key]);
      if (v === undefined) return [];
      const message = key === "marks" ? "These words are plain: no bold, italic or links." : `There is no "${key}" here. It takes ${takesOf.join(", ")}.`;
      return [{ path: [...path, key], message }];
    });
  }
  // Spaces around words go, and a line with nothing after it is one left out.
  if (given === undefined || given === read || (typeof given === "string" && given.trim() === read) || (given === null && isPlain(read))) return [];
  const right = schema ? takes(schema) : "";
  return [{ path, message: `This would not be saved as it is written.${right ? ` It takes ${isPlain(read) ? "lines of its own: " : ""}${right}, or leave the line out.` : ""}` }];
}

/** Words written as Markdown are one line, so a place inside their tree is that line. */
function onFile(path: Path, file: unknown): Path {
  let at = file;
  const end = path.findIndex((key) => {
    if (typeof at !== "object" || at === null) return true;
    at = (at as Plain)[key as string];
    return false;
  });
  return end < 0 ? path : path.slice(0, end);
}

/** Where the schema stopped, else the block it is in. */
function issuesOf(problems: readonly DocumentProblem[], document: Plain): ValueIssue[] {
  const places = new Map<unknown, Path>();
  mapBlocks(document.blocks, (b, path) => (places.has(b.id) || places.set(b.id, ["blocks", ...path]), b));
  return problems.map((p) => ({ path: p.path?.length ? [...p.path] : (places.get(p.blockId) ?? []), message: p.sentence }));
}

type DocumentProblem = Pick<Problem, "sentence" | "blockId" | "path">;

export interface Indexed {
  id: string;
  file: string;
  title: string;
}

export interface Item {
  id: string;
  title: string;
  state: string | null;
  updatedAt: Date;
  /**
   * Changes when a line of the file would. Asked again under the row's lock (`save`'s `still`), so it is made from the
   * row alone.
   */
  revision: string;
  /** Comments at the top: nothing in them is read back. */
  about: string[];
  lines: Plain;
  document: Plain;
  /** Archived, or sent. */
  closed?: string;
}

export interface Kind {
  path: string;
  title: string;
  readme: string;
  lines: readonly string[];
  parts: readonly string[];
  schemas: BlockSchemas;
  /** For what a line of its other parts takes. */
  schema: unknown;
  blank: () => Plain;
  id: RegExp;
  index: (db: Db) => Promise<Indexed[]>;
  items: (db: Db, ids: readonly string[]) => Promise<Item[]>;
  /** `document` is null when its schema cannot read it. */
  check: (db: Db, by: User, document: Plain, item: Item | null) => Promise<{ read: object | null; problems: readonly DocumentProblem[]; notes?: string[] }>;
  /** Through the function the screen's Save runs. `file` is the name a new one was given. */
  save: (db: Db, by: User, change: { item: Item | null; file: string; lines: Plain; document?: Plain }) => Promise<Refused | { id: string; notes: string[] }>;
  /** The refusals of `save` that mean it changed since it was read. */
  stale: string;
  about: ReadonlyArray<readonly [RegExp, string]>;
  after: (db: Db, item: Item) => Promise<string[]>;
}

export const revisionOf = (value: unknown): string => createHash("sha256").update(stable(value)).digest("base64url").slice(0, 22);

/** The oldest keeps the plain name, a younger one with the same name adds its id. */
export function namedAfter(rows: ReadonlyArray<{ id: string; name: string }>): Indexed[] {
  const taken = new Set<string>();
  return rows.map(({ id, name }) => {
    const base = fileNameOf(name);
    const file = base && !taken.has(base) ? base : [base, id].filter(Boolean).join(".");
    taken.add(file);
    return { id, title: name, file };
  });
}
export const fileNameOf = (name: string): string => slugify(name, { decompose: "strip-marks", maxLength: 80, retrimAfterCut: true });

/** A copy (`cp`) still says the name of what it was copied from, so a name that is taken gives way to the file's. */
export function newName(file: string, given: unknown, index: readonly Indexed[]): { name: unknown; notes: string[] } {
  if (given === undefined) return { name: titleFromFile(file), notes: [] };
  const base = fileNameOf(String(given));
  if (base === file || !index.some((x) => x.file === base)) return { name: given, notes: [] };
  return { name: titleFromFile(file), notes: [`It is called ${titleFromFile(file)}, from the file's name: ${String(given)} is another one's.`] };
}

export function toDo(problems: ReadonlyArray<Pick<Problem, "sentence" | "level">>, out: string): string[] {
  const words = (level: Problem["level"], lead: string) => problems.filter((p) => p.level === level).slice(0, 5).map((p) => `${lead}: ${p.sentence}`);
  return [...words("fix", `Before it can ${out}`), ...words("advice", "Worth a look")];
}

class Undo extends Error {}
/** A refusal by any of them undoes them all. */
export async function wholly<T extends object>(db: Db, run: (tx: Tx) => Promise<Refused | T>): Promise<Refused | T> {
  try {
    return await db.transaction(async (tx) => {
      const done = await run(tx);
      if (isRefused(done)) throw new Undo(done.error);
      return done;
    });
  } catch (err) {
    if (err instanceof Undo) return { error: err.message };
    throw err;
  }
}

const LIST_PAGE = Math.min(200, FILE_LIST_MAX);

export function documentFolder(kind: Kind): ToolFolder<McpCtx> {
  const shown = (item: Item): Plain => ({ ...item.lines, ...Object.fromEntries(kind.parts.map((p) => [p, p === "blocks" ? blocksOut(item.document.blocks as unknown[], kind.schemas) : item.document[p]])) });
  const textOf = (item: Item): string => `${item.about.map((line) => `# ${line}\n`).join("")}${formatYamlFile(shown(item))}`;
  const find = async (db: Db, index: readonly Indexed[], name: string): Promise<Item | null> => {
    const id = index.find((x) => x.file === name)?.id ?? name.slice(name.lastIndexOf(".") + 1);
    return index.some((x) => x.id === id) || kind.id.test(id) ? ((await kind.items(db, [id]))[0] ?? null) : null;
  };

  return {
    path: kind.path,
    ext: ".yaml",
    title: kind.title,
    readme: kind.readme,

    async list(_ctx, { cursor, query }) {
      const db = getDb();
      const q = query?.toLowerCase() ?? "";
      const found = (await kind.index(db))
        .filter((x) => (!cursor || x.file > cursor) && (x.file.toLowerCase().includes(q) || x.title.toLowerCase().includes(q)))
        .sort((a, b) => (a.file < b.file ? -1 : 1));
      const page = found.slice(0, LIST_PAGE);
      const items = new Map((page.length ? await kind.items(db, page.map((x) => x.id)) : []).map((i) => [i.id, i]));
      return {
        entries: page.flatMap(({ id, file }): FileEntry[] => {
          const i = items.get(id);
          return i ? [{ name: file, title: i.title, state: i.state, updatedAt: i.updatedAt.toISOString(), revision: i.revision }] : [];
        }),
        nextCursor: found.length > page.length ? page.at(-1)!.file : null,
      };
    },

    async read(_ctx, name) {
      const db = getDb();
      const item = await find(db, await kind.index(db), name);
      return item && { text: textOf(item), revision: item.revision };
    },

    async write(ctx, name, text, at) {
      const db = getDb();
      const item = await find(db, await kind.index(db), name);
      if (item && text === textOf(item)) return { ok: true, name, revision: item.revision, notes: [] };
      if (!item && at.revision !== null) return refuseWrite("conflict", "It is no longer here: it was archived, or has another name now. List the folder.");
      if (item && at.revision === null) return refuseWrite("conflict", "There is a file with this name already. Read it before writing it, or use another name.");
      if (item && at.revision !== item.revision) return refuseWrite("conflict", CHANGED);
      if (item?.closed) return refuseWrite("refused", item.closed);

      const yaml = parseYamlFile(text);
      if (!yaml.ok) return refuseWrite("invalid", ...yaml.problems);
      const keys = item && Object.keys(item.lines).length === 0 ? kind.parts : [...kind.lines, ...kind.parts];
      if (!isPlain(yaml.value)) return refuseWrite("invalid", `The file is lines of "name: value": ${keys.join(", ")}. The folder's README.md has a whole one.`);
      const file = yaml.value;
      const invalid = (issues: readonly ValueIssue[]) => refuseWrite("invalid", ...yaml.problems(issues.map((i) => ({ ...i, path: onFile([...i.path] as Path, file) }))));
      const unknown = Object.keys(file).filter((k) => !keys.includes(k));
      if (unknown.length) return invalid(unknown.map((k) => ({ path: [k], message: `There is no "${k}" here. The file takes ${keys.join(", ")}.` })));

      const now = item ? shown(item) : {};
      const differs = (k: string) => file[k] !== undefined && stable(file[k]) !== stable(now[k]);
      const lines = Object.fromEntries(kind.lines.filter(differs).map((k) => [k, file[k] ?? ""]));
      let document: Plain | undefined;
      let changed: string[] = [];
      if (!item || kind.parts.some(differs)) {
        const base = item?.document ?? kind.blank();
        const { blocks, issues } = blocksIn(file.blocks ?? blocksOut(base.blocks as unknown[], kind.schemas), kind.schemas, base.blocks as unknown[]);
        if (issues.length) return invalid(issues);
        document = { ...base, ...Object.fromEntries(kind.parts.map((p) => [p, file[p] ?? base[p]])), blocks };
        const { read, problems, notes } = await kind.check(db, ctx.user, document, item);
        const dropped = read ? kind.parts.flatMap((p) => strays(document![p], (read as Plain)[p], kind.schemas, under(kind.schema as Shape, p), [p])) : [];
        if (dropped.length || problems.length) return invalid([...dropped, ...issuesOf(problems, document)]);
        changed = notes ?? [];
      }
      if (item && !document && Object.keys(lines).length === 0) return { ok: true, name, revision: item.revision, notes: ["Nothing in it changed, so nothing was saved."] };

      const done = await kind.save(db, ctx.user, { item, file: name, lines, document });
      if (isRefused(done)) {
        if (done.error === kind.stale) return refuseWrite("conflict", CHANGED);
        const line = kind.about.find(([words]) => words.test(done.error))?.[1];
        return invalid([{ path: line && file[line] !== undefined ? [line] : [], message: done.error }]);
      }
      const saved = (await kind.items(db, [done.id]))[0]!;
      const is = (await kind.index(db)).find((x) => x.id === done.id)?.file ?? name;
      const left = Object.keys(now).filter((k) => file[k] === undefined);
      return {
        ok: true,
        name: is,
        revision: saved.revision,
        notes: [
          ...(is === name ? [] : [`Its file is /swift/${kind.path}/${is}.yaml.`]),
          ...(left.length ? [`Left as it was, for it is not in the file: ${left.join(", ")}.`] : []),
          ...changed,
          ...done.notes,
          ...(await kind.after(db, saved)),
        ],
      };
    },
  };
}

const CHANGED = "It changed since it was read. Read it again, and make the change on what it says now.";
