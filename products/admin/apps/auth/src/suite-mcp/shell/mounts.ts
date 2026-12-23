import { FILE_TEXT_MAX_BYTES, isFileName, type FileProblem, type FolderListing } from "@codefox/shared/mcp/files.ts";
import { callTool, directiveRefusal, recorder } from "../call";
import { isTextMime } from "../file-content";
import type { SuiteFileMeta } from "../files";
import { mountName, SUITE_PRODUCTS, type SuiteProduct } from "../names";
import { filterAllows, filterAllowsTool } from "../toolsets";
import type { GatewayDeps } from "../types";
import { rpc } from "../upstream";

/**
 * `/<app>/<folder>/<name><ext>` from each app's files, and `/files`, the person's own. Every one is a call as
 * the person through `callTool`, or a read of their own store, checked again whatever the script's process
 * says: the revision a write goes out with is the one kept here, and a path is only ever one of the shapes
 * below.
 */

/** A larger one is handed on by its id, not read. */
const OPEN_MAX_BYTES = 2_000_000;
const LIST_PAGES = 10;
const FILES = "files";
const README = "README.md";

const FILES_README = `# Your Foxden files

Every file here is yours alone and is kept for seven days: what you upload, what you write here, and what an app
returned to you.

- Text (csv, json, md, html, txt) opens like any file: \`head /files/leads.csv\`.
- A PDF or an office document is read with \`foxden read /files/contract.pdf\` (\`--pages 2-5\` for a PDF's pages).
- Write one: \`fennec list_deals | jq -r '.rows[] | [.title, .status] | @csv' > /files/deals.csv\`.
- Hand one to an app's command as \`foxden-file:<name>\`: \`library save_page --file foxden-file:contract.pdf\`. The
  bytes go to the app without passing through the script.
- \`foxden files\` lists them with their ids, sizes and when each expires.
- Get one out with the tool foxden_download_file, or bring one in with foxden_upload_file.
`;

export type Kept = { path: string; outcome: "saved" | "unchanged" | "deleted" | "refused"; notes: string[] };

type Reply = Record<string, unknown>;
const no = (message: string): Reply => ({ ok: false, message });
const missing: Reply = { ok: false, missing: true, message: "no such file" };

interface AppFile {
  app: SuiteProduct;
  folder: FolderListing;
  /** Without the folder's extension. */
  name: string;
}

const problemLine = (p: FileProblem) => `${p.line ? `line ${p.line}: ` : ""}${p.path ? `${p.path}: ` : ""}${p.message}`;

const wordsOf = (result: unknown): string =>
  ((result as { content?: Array<{ text?: unknown }> } | null)?.content ?? []).map((c) => (typeof c.text === "string" ? c.text : "")).join("\n") || "refused";

export class Mounts {
  readonly kept = new Map<string, Kept>();
  readonly pending = new Set<string>();
  private seen = new Map<string, string>();
  private files: Promise<Map<string, SuiteFileMeta>> | null = null;
  private readonly deps: GatewayDeps;
  private readonly now: () => number;
  /** Throws when the script has made too many. */
  private readonly spend: () => void;

  constructor(deps: GatewayDeps, now: () => number, spend: () => void) {
    this.deps = deps;
    this.now = now;
    this.spend = spend;
  }

  /**
   * One conversation's. A client that names no session has none: two of its conversations would share what each
   * had read.
   */
  private memoryKey = (path: string) => `${this.deps.identityId}\u0000${this.deps.session ?? ""}\u0000${path}`;
  private saw(path: string, revision: string) {
    this.seen.set(path, revision);
    if (this.deps.session) this.deps.cache.shell.revisions.set(this.memoryKey(path), revision, this.now());
  }
  private known = (path: string) => this.seen.get(path) ?? (this.deps.session ? this.deps.cache.shell.revisions.get(this.memoryKey(path), this.now()) : undefined);

  async answer(op: string, path: string, message: Record<string, unknown>): Promise<Reply> {
    const parts = path.split("/").slice(1);
    if (!path.startsWith("/") || path.length > 400 || parts.length > 3 || (path !== "/" && parts.some((p) => !p || p === "." || p === ".."))) return missing;
    // `rg` and `git` look for their own dot files; an app has none.
    if ((op === "stat" || op === "read") && parts[0] !== FILES && parts[2]?.startsWith(".")) return missing;
    switch (op) {
      case "list":
        return this.list(path === "/" ? [] : parts);
      case "stat":
        return this.stat(parts);
      case "read":
        return this.read(path, parts);
      case "may-write":
      case "may-remove": {
        const may = await this.mayChange(path, parts, op === "may-remove");
        if (may === null) {
          this.pending.add(path);
          return { ok: true };
        }
        this.kept.set(path, refused(path, may));
        return no(may);
      }
      // The script deleted what it had not saved yet.
      case "forget":
        this.pending.delete(path);
        return { ok: true };
      case "save":
      case "remove": {
        const text = op === "save" ? textOf(message.b64) : null;
        this.pending.delete(path);
        // `mv a b` is a save of b and a delete of a: a refused save must not cost the only copy.
        const lost = op === "remove" ? [...this.kept.values()].find((k) => k.outcome === "refused") : undefined;
        const kept = lost
          ? refused(path, `not deleted, because ${lost.path} was not saved`)
          : op === "save" && text === null
            ? refused(path, "The file is not plain UTF-8 text.")
            : await this.change(path, parts, text).catch((error: unknown) => refused(path, error instanceof Error ? error.message : "failed"));
        this.kept.set(path, kept);
        return { ok: kept.outcome !== "refused", message: kept.notes.join("; ") };
      }
      default:
        return no("unknown request");
    }
  }

  private async folders(app: SuiteProduct): Promise<FolderListing[] | string> {
    const key = `${this.deps.identityId}\u0000${app.app}`;
    const hit = this.deps.cache.shell.folders.get(key, this.now());
    if (hit) return hit;
    const upstream = (await this.deps.reach()).upstreams.find((u) => u.app === app.app);
    if (!upstream) return [];
    const minted = await this.deps.mint(app.app);
    if (!minted.ok) return `Foxden would not act as you there right now (${minted.reason}).`;
    const out = await rpc({ url: upstream.url, token: minted.token, method: "files/folders", timeoutMs: this.deps.listTimeoutMs ?? 8_000, fetchImpl: this.deps.fetchImpl });
    if (out.kind !== "ok") return "The app did not answer; try again shortly.";
    // An app on an older build has no such method, and no folders.
    const raw = (out.message.result as { folders?: unknown } | undefined)?.folders;
    const folders = (Array.isArray(raw) ? raw : []).filter((f): f is FolderListing => typeof f?.path === "string" && typeof f.ext === "string" && typeof f.readme === "string" && Array.isArray(f.verbs));
    this.deps.cache.shell.folders.set(key, folders, this.now());
    return folders;
  }
  /** A narrowed connection has only the verbs its set names. */
  private async mounted(app: SuiteProduct): Promise<FolderListing[] | string> {
    const all = await this.folders(app);
    return typeof all === "string" ? all : all.filter((f) => filterAllowsTool(this.deps.filter, app.prefix, `files.${f.path}.list`));
  }
  private appAt = (name: string | undefined) => SUITE_PRODUCTS.find((p) => mountName(p) === name && filterAllows(this.deps.filter, p.prefix));

  private async fileAt(parts: string[]): Promise<AppFile | string | null> {
    const app = this.appAt(parts[0]);
    if (!app || parts.length !== 3) return null;
    const folders = await this.mounted(app);
    if (typeof folders === "string") return folders;
    const folder = folders.find((f) => f.path === parts[1]);
    if (!folder) return null;
    const name = parts[2]!.endsWith(folder.ext) ? parts[2]!.slice(0, -folder.ext.length) : "";
    return isFileName(name) ? { app, folder, name } : `a file here is named with letters, digits, dot, dash and underscore, and ends in ${folder.ext}`;
  }
  private call(file: { app: SuiteProduct; folder: FolderListing }, verb: string, args: Record<string, unknown>): Promise<unknown> {
    this.spend();
    return callTool(`${file.app.prefix}_files.${file.folder.path}.${verb}`, args, this.deps, this.now);
  }

  private async list(parts: string[]): Promise<Reply> {
    const dirs = (names: string[]) => ({ ok: true, entries: names.map((name) => ({ name, dir: true })) });
    if (parts.length === 0) {
      const reach = await this.deps.reach();
      const apps = SUITE_PRODUCTS.filter((p) => filterAllows(this.deps.filter, p.prefix) && reach.upstreams.some((u) => u.app === p.app));
      const found = await Promise.all(apps.map(async (p) => ((await this.mounted(p)).length ? [mountName(p)] : [])));
      return dirs([...(this.deps.files ? [FILES] : []), ...found.flat()]);
    }
    if (parts[0] === FILES) {
      if (parts.length > 1 || !this.deps.files) return missing;
      const mine = await this.myFiles();
      const entries = [...mine].map(([name, f]) => ({ name, mtime: f.createdAt, size: f.size }));
      return { ok: true, entries: mine.has(README) ? entries : [{ name: README }, ...entries] };
    }
    const app = this.appAt(parts[0]);
    if (!app) return missing;
    const folders = await this.mounted(app);
    if (typeof folders === "string") return no(folders);
    if (parts.length === 1) return folders.length ? dirs(folders.map((f) => f.path)) : missing;
    const folder = folders.find((f) => f.path === parts[1]);
    if (!folder || parts.length > 2) return missing;
    const entries: Array<{ name: string; mtime?: string }> = [{ name: README }];
    let cursor: string | null = null;
    for (let page = 0; page < LIST_PAGES; page++) {
      const result = await this.call({ app, folder }, "list", cursor ? { cursor } : {});
      const data = (result as { structuredContent?: { entries?: Array<{ name?: unknown; updatedAt?: unknown }>; nextCursor?: unknown } }).structuredContent;
      if (!Array.isArray(data?.entries)) return no(wordsOf(result));
      for (const e of data.entries) if (isFileName(e.name)) entries.push({ name: `${e.name}${folder.ext}`, ...(typeof e.updatedAt === "string" ? { mtime: e.updatedAt } : {}) });
      cursor = typeof data.nextCursor === "string" ? data.nextCursor : null;
      if (!cursor) return { ok: true, entries };
    }
    return no(`holds more than ${entries.length} files; use the app's own list command.`);
  }

  /** Its revision is not kept: a script that only looked has not read what it would overwrite. */
  private async stat(parts: string[]): Promise<Reply> {
    if (parts[0] === FILES) return parts.length === 2 && (parts[1] === README || (await this.myFiles()).has(parts[1]!)) ? { ok: true } : missing;
    if (parts[2] === README) return { ok: (await this.read("", parts)).ok === true, missing: true };
    const file = await this.fileAt(parts);
    if (typeof file === "string") return no(file);
    const got = file && (await this.readApp(file));
    if (!got || ("message" in got && got.message === null)) return missing;
    return "text" in got ? { ok: true } : no(got.message!);
  }
  private async read(path: string, parts: string[]): Promise<Reply> {
    if (parts[0] === FILES) return parts.length === 2 ? this.openMine(path, parts[1]!) : missing;
    if (parts[2] === README) {
      const app = this.appAt(parts[0]);
      const folders = app ? await this.mounted(app) : [];
      if (typeof folders === "string") return no(folders);
      const folder = folders.find((f) => f.path === parts[1]);
      return folder ? bytes(folder.readme) : missing;
    }
    const file = await this.fileAt(parts);
    if (typeof file === "string") return no(file);
    if (!file) return missing;
    const got = await this.readApp(file);
    if (!("text" in got)) return got.message === null ? missing : no(got.message);
    this.saw(path, got.revision);
    return bytes(got.text);
  }
  /** The file's text and revision; `message` null when there is none. */
  private async readApp(file: AppFile): Promise<{ text: string; revision: string } | { message: string | null }> {
    const result = await this.call(file, "read", { name: file.name });
    const data = (result as { structuredContent?: { ok?: unknown; text?: unknown; revision?: unknown; code?: unknown } }).structuredContent;
    if (data?.ok === true && typeof data.text === "string" && typeof data.revision === "string") {
      return { text: data.text, revision: data.revision };
    }
    return { message: data?.code === "not_found" ? null : wordsOf(result) };
  }

  private barred(parts: string[]): string | null {
    if (this.deps.filter?.readOnly) return "read-only: this script may change nothing";
    if (parts.length < 2) return "not a file";
    return parts[parts.length - 1] === README && parts[0] !== FILES ? "the README is the app's own" : null;
  }

  /** Null when it may. The save asks everything again. */
  private async mayChange(path: string, parts: string[], removes: boolean): Promise<string | null> {
    const barred = this.barred(parts);
    if (barred) return barred;
    if (parts[0] === FILES) return this.mayChangeMine(parts, removes);
    const file = await this.fileAt(parts);
    if (typeof file === "string") return file;
    if (!file) return "no such folder";
    if (removes) return file.folder.verbs.includes("remove") ? null : "a file here is not deleted as a file; the app has a command for it";
    if (this.known(path) !== undefined) return null;
    // Never read by this conversation: only a new file may be written.
    const there = await this.readApp(file);
    if ("message" in there) return there.message;
    return `already exists and has not been read here. Read it first, in the same script (cat ${path}), so that a change someone else made is not lost`;
  }

  private async change(path: string, parts: string[], text: string | null): Promise<Kept> {
    const barred = this.barred(parts);
    if (barred) return refused(path, barred);
    if (parts[0] === FILES) return this.changeMine(path, parts, text);
    const file = await this.fileAt(parts);
    if (!file || typeof file === "string") return refused(path, file ?? "no such folder");
    if (text === null) {
      const read = this.known(path);
      const result = await this.call(file, "remove", { name: file.name, ...(read === undefined ? {} : { revision: read }) });
      const data = (result as { structuredContent?: { ok?: unknown; message?: unknown } }).structuredContent;
      if (data?.ok !== true) return refused(path, typeof data?.message === "string" ? data.message : wordsOf(result));
      this.seen.delete(path);
      this.deps.cache.shell.revisions.delete(this.memoryKey(path));
      return { path, outcome: "deleted", notes: [] };
    }
    const revision = this.known(path) ?? null;
    const result = await this.call(file, "write", { name: file.name, text, revision });
    const data = (result as { structuredContent?: { ok?: unknown; code?: unknown; revision?: unknown; name?: unknown; notes?: unknown; problems?: unknown } }).structuredContent;
    if (data?.ok === true && typeof data.revision === "string") {
      // The product may save it under another name (a slug it had to change): that is the file this revision is of.
      const at = isFileName(data.name) ? `/${parts[0]}/${parts[1]}/${data.name}${file.folder.ext}` : path;
      this.saw(at, data.revision);
      const notes = (Array.isArray(data.notes) ? data.notes : []).filter((n): n is string => typeof n === "string");
      return { path, outcome: data.revision === revision ? "unchanged" : "saved", notes: at === path ? notes : [`saved as ${at}`, ...notes] };
    }
    const problems = (Array.isArray(data?.problems) ? (data.problems as FileProblem[]) : []).slice(0, 30).map(problemLine);
    if (data?.code === "conflict") return refused(path, `someone else changed it since it was read; read it again and redo the change. ${problems.join("; ")}`.trim());
    return refused(path, ...(problems.length ? problems : [wordsOf(result)]));
  }

  /** The newest of a name has it, an older one its id in front. */
  myFiles(): Promise<Map<string, SuiteFileMeta>> {
    return (this.files ??= this.record("foxden_list_files", {}, async (store) => {
      const out = new Map<string, SuiteFileMeta>();
      let cursor: string | null = null;
      for (let page = 0; page < LIST_PAGES; page++) {
        const got = await store.list({ limit: 100, cursor });
        if ("invalidCursor" in got) break;
        for (const f of got.files) {
          const name = f.fileName.replace(/[/\0]/g, "_");
          out.set(out.has(name) ? `${f.id}-${name}` : name, f);
        }
        cursor = got.nextCursor;
        if (!cursor) break;
      }
      return out;
    }));
  }
  forgetMine() {
    this.files = null;
  }

  /** Under the name it has always been recorded and switched off by. */
  async record<T>(name: string, args: Record<string, unknown>, run: (store: NonNullable<GatewayDeps["files"]>) => Promise<T>): Promise<T> {
    if (!this.deps.files) throw new Error("Foxden files are not available on this connection");
    this.spend();
    const record = recorder(this.deps, "management", name, args, this.now);
    const refusal = await directiveRefusal(this.deps, name);
    if (refusal) {
      await record("refused", refusal);
      throw new Error(`Refused: ${refusal}`);
    }
    try {
      const out = await run(this.deps.files);
      await record("succeeded", null);
      return out;
    } catch (error) {
      await record("failed", "tool_error");
      throw error;
    }
  }

  private async openMine(path: string, name: string): Promise<Reply> {
    const file = (await this.myFiles()).get(name);
    if (!file) return name === README ? bytes(FILES_README) : missing;
    if (!isTextMime(file.mimeType)) return no(`is not text (${file.mimeType}). Read a document's words with: foxden read ${path}`);
    if (file.size > OPEN_MAX_BYTES) return no(`is ${Math.round(file.size / 1e6)} MB, too large to open here; hand it to an app as foxden-file:${file.id}`);
    const got = await this.record("foxden_read_file", { file_id: file.id }, (store) => store.read(file.id, "read"));
    if (!got) return missing;
    this.saw(path, file.id);
    return { ok: true, b64: Buffer.from(got.bytes).toString("base64") };
  }
  private async mayChangeMine(parts: string[], removes: boolean): Promise<string | null> {
    if (parts.length !== 2) return "/files has no folders";
    if (parts[1]!.length > 200) return "that name is too long";
    if (!removes && this.deps.scheduledRun === "repeats") {
      return "a repeating script stores nothing here: each run would keep another copy in your organisation's shared space";
    }
    await this.myFiles();
    return null;
  }
  private async changeMine(path: string, parts: string[], text: string | null): Promise<Kept> {
    const may = await this.mayChangeMine(parts, text === null);
    if (may) return refused(path, may);
    const name = parts[1]!;
    this.forgetMine();
    const old = (await this.myFiles()).get(name);
    const read = this.known(path);
    // Files here are never changed in place: a new one takes the name. What it replaces goes only when it is the
    // one that was read.
    if (old && read !== undefined && read !== old.id) return refused(path, "a newer file has this name now; read it again and redo the change");
    if (text === null) {
      if (!old) return refused(path, "no such file");
      const gone = await this.record("foxden_delete_file", { file_id: old.id }, (store) => store.remove(old.id));
      this.forgetMine();
      return gone ? { path, outcome: "deleted", notes: [] } : refused(path, "no such file");
    }
    const body = Buffer.from(text, "utf8");
    if (body.length > FILE_TEXT_MAX_BYTES) return refused(path, "a file written here holds at most 1 MB; use foxden_upload_file");
    const made = await this.record("foxden_write_file", { file_name: name }, (store) => store.create({ fileName: name, bytes: body, source: "written" }));
    if (!made.ok) return refused(path, made.code === "quota_exceeded" ? "your organisation's Foxden files are full; delete some (rm /files/...) or wait for old ones to expire" : "the file is too large");
    if (old && read === old.id && old.id !== made.file.id) await this.record("foxden_delete_file", { file_id: old.id }, (store) => store.remove(old.id));
    this.forgetMine();
    this.saw(path, made.file.id);
    return { path, outcome: "saved", notes: [`${made.file.id}, kept until ${made.file.expiresAt.slice(0, 10)}`] };
  }
}

const refused = (path: string, ...notes: string[]): Kept => ({ path, outcome: "refused", notes });
const bytes = (text: string): Reply => ({ ok: true, b64: Buffer.from(text, "utf8").toString("base64") });

/** Null when it is not UTF-8 text. */
function textOf(b64: unknown): string | null {
  if (typeof b64 !== "string") return null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.from(b64, "base64"));
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}
