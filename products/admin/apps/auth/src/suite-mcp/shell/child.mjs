/**
 * The process a `foxden_shell` script runs in: an empty environment, no network, no disk, no key. Every app
 * command and every file outside `/tmp` is a line of JSON to Admin's server (`process.ts`), which checks each
 * again (`session.ts`): nothing decided here is what keeps a person inside their access.
 * Plain JavaScript on just-bash alone: `scripts/build-shell.mjs` makes one file of it, and development runs it
 * as it is.
 */
import { createInterface } from "node:readline";
import { Bash, defineCommand, InMemoryFs } from "just-bash";
import { arith } from "./arith.mjs";
import { awk, csvjson, jq, xan, yq } from "./jq.mjs";
import { sed } from "./sed.mjs";
import { date, each, find, mktemp, others, printf, seq, stat } from "./small.mjs";
import { STAGE, syntax } from "./syntax.mjs";
import { comm, cut, greps, head, paste, sort, tac, tail, uniq, xargs } from "./text.mjs";

/** Less the ones that wait (`sleep`), unpack archives, run another language or a database. */
const COMMANDS = (
  "echo cat printf ls mkdir mktemp rmdir touch rm cp mv chmod pwd head tail wc stat grep fgrep egrep rg sed sort uniq comm cut " +
  "paste tr rev nl fold column join tee find basename dirname tree env printenv xargs true " +
  "false bash sh jq base64 diff date seq md5sum sha1sum sha256sum html-to-markdown which tac yq time"
).split(" ");

/** `FILE_TEXT_MAX_BYTES` in the files contract; the server holds a file to it again. */
const MAX_FILE_BYTES = 1_000_000;

const COUNTS = Object.fromEntries(
  ["maxCommandCount", "maxLoopIterations", "maxAwkIterations", "maxSedIterations", "maxJqIterations", "maxWorkUnits", "maxQueryElements"].map((name) => [name, 1_000_000_000]),
);

const { stdin, stdout, exit } = process;
const write = stdout.write.bind(stdout);
const send = (message) => write(`${JSON.stringify(message)}\n`);

let lastId = 0;
const waiting = new Map();
/** `{ ok: true, ... }` or `{ ok: false, message }`. */
const ask = (message) =>
  new Promise((resolve) => {
    const id = ++lastId;
    waiting.set(id, resolve);
    send({ ...message, id });
  });

const enoent = (verb, path) => Object.assign(new Error(`ENOENT: no such file or directory, ${verb} '${path}'`), { code: "ENOENT" });
/**
 * A refusal has a system code, so the command that met it fails and the script goes on. Most commands print
 * the code's own words, so each reason is kept and said once at the end (`run`).
 */
const reasons = new Set();
const refuse = (path, why) => {
  reasons.add(`${path}: ${why}`);
  return Object.assign(new Error(`EACCES: ${why}, '${path}'`), { code: "EACCES" });
};
const bytesOf = (content, options) =>
  typeof content === "string"
    ? Uint8Array.from(Buffer.from(content, (typeof options === "string" ? options : options?.encoding) === "binary" ? "latin1" : (typeof options === "string" ? options : options?.encoding) ?? "utf8"))
    : Uint8Array.from(content);

/**
 * The apps' folders and `/files` come from the server as they are looked at; everything else is memory that
 * ends with the script. A write to a server file is held here until the next app command or the script's end.
 */
class SuiteFs {
  memory = new InMemoryFs();
  /** Path to bytes, or null to delete, in the order they were made. */
  held = new Map();
  /** Null when there is no such file. */
  texts = new Map();
  there = new Map();
  listings = new Map();

  constructor(roots) {
    this.roots = new Set(roots);
  }

  norm(path) {
    return this.memory.resolvePath("/", path);
  }
  remote(path) {
    return this.roots.has(path.split("/")[1]);
  }

  /** Held writes counted; null when there is no such folder. */
  async listing(dir) {
    if (!this.listings.has(dir)) {
      this.listings.set(
        dir,
        ask({ op: "list", path: dir }).then((r) => {
          if (r.ok) return new Map(r.entries.map((e) => [e.name, { dir: e.dir === true, mtime: new Date(e.mtime ?? 0), size: e.size }]));
          if (r.missing) return null;
          throw refuse(dir, r.message);
        }),
      );
    }
    const found = await this.listings.get(dir);
    if (!found) return null;
    const names = new Map(found);
    for (const [path, bytes] of this.held) {
      const cut = path.lastIndexOf("/");
      if (path.slice(0, cut) !== dir) continue;
      if (bytes) names.set(path.slice(cut + 1), { dir: false, mtime: new Date() });
      else names.delete(path.slice(cut + 1));
    }
    return names;
  }
  async entry(path) {
    const parts = path.split("/").filter(Boolean);
    if (parts.length === 1) return (await this.listing(path)) ? { dir: true, mtime: new Date(0) } : null;
    const dir = `/${parts.slice(0, -1).join("/")}`;
    // Asked for by itself unless its folder has been listed: a folder too long to list still opens. Asking whether
    // it is there is not reading it, so it is not yet one the script may overwrite.
    if (parts.length === 3 && !(await this.listings.get(dir)?.catch(() => null))) {
      if (this.held.has(path)) return this.held.get(path) ? { dir: false, mtime: new Date() } : null;
      if (!this.there.has(path)) this.there.set(path, ask({ op: "stat", path }));
      const r = await this.there.get(path);
      if (!r.ok && !r.missing) throw refuse(path, r.message);
      return r.ok ? { dir: false, mtime: new Date(0) } : null;
    }
    const names = await this.listing(dir);
    return names?.get(parts.at(-1)) ?? null;
  }
  async fresh(path) {
    const r = await ask({ op: "stat", path });
    return r.missing === true;
  }
  async bytes(path) {
    if (this.held.has(path)) return this.held.get(path);
    if (!this.texts.has(path)) {
      this.texts.set(
        path,
        ask({ op: "read", path }).then((r) => {
          if (r.ok) return Uint8Array.from(Buffer.from(r.b64, "base64"));
          if (r.missing) return null;
          throw refuse(path, r.message);
        }),
      );
    }
    return this.texts.get(path);
  }
  /** Asked now, so `cat >` fails where it stands and not at the end. */
  async hold(path, bytes) {
    if (bytes && bytes.length > MAX_FILE_BYTES) throw refuse(path, "a file here holds at most 1 MB");
    if (!this.held.has(path)) {
      const may = await ask({ op: bytes ? "may-write" : "may-remove", path });
      if (!may.ok) throw refuse(path, may.message);
    }
    this.held.delete(path);
    this.held.set(path, bytes);
  }
  /** One message a file, and then forgotten: what a file holds is the server's to say. */
  async flush() {
    for (const [path, bytes] of this.held) {
      await ask(bytes ? { op: "save", path, b64: Buffer.from(bytes).toString("base64") } : { op: "remove", path });
      this.texts.delete(path);
      this.there.delete(path);
      this.listings.delete(path.slice(0, path.lastIndexOf("/")));
    }
    this.held.clear();
  }

  async readFileBuffer(p) {
    const path = this.norm(p);
    if (!this.remote(path)) return this.memory.readFileBuffer(path);
    if ((await this.entry(path))?.dir) throw Object.assign(new Error(`EISDIR: illegal operation on a directory, read '${path}'`), { code: "EISDIR" });
    const bytes = await this.bytes(path);
    if (!bytes) throw enoent("open", path);
    return bytes;
  }
  async readFile(p, options) {
    const encoding = typeof options === "string" ? options : options?.encoding;
    if (!this.remote(this.norm(p))) return this.memory.readFile(this.norm(p), options);
    return Buffer.from(await this.readFileBuffer(p)).toString(encoding === "binary" ? "latin1" : (encoding ?? "utf8"));
  }
  /** The memory makes a folder that is missing; the real thing says so. */
  async inFolder(path) {
    if (!(await this.memory.exists(path.replace(/\/[^/]*$/, "") || "/"))) throw enoent("open", path);
    return this.memory;
  }
  async writeFile(p, content, options) {
    const path = this.norm(p);
    if (!this.remote(path)) return (await this.inFolder(path)).writeFile(path, content, options);
    return this.hold(path, bytesOf(content, options));
  }
  async appendFile(p, content, options) {
    const path = this.norm(p);
    if (!this.remote(path)) return (await this.inFolder(path)).appendFile(path, content, options);
    const before = (await this.bytes(path)) ?? new Uint8Array();
    return this.hold(path, Uint8Array.from(Buffer.concat([before, bytesOf(content, options)])));
  }
  async exists(p) {
    const path = this.norm(p);
    return this.remote(path) ? (await this.entry(path)) !== null : this.memory.exists(path);
  }
  async stat(p) {
    const path = this.norm(p);
    if (!this.remote(path)) return this.memory.stat(path);
    const found = await this.entry(path);
    if (!found) throw enoent("stat", path);
    // Before a file is read its size is the most one holds, which no reader takes for an empty file or for one
    // that grew (`rg`).
    const known = this.held.get(path) ?? (this.texts.has(path) ? await this.texts.get(path) : null);
    return { isFile: !found.dir, isDirectory: found.dir, isSymbolicLink: false, identity: `suite:${path}`, mode: found.dir ? 0o755 : 0o644, size: found.dir ? 0 : (known?.length ?? found.size ?? MAX_FILE_BYTES), mtime: found.mtime };
  }
  lstat(p) {
    return this.remote(this.norm(p)) ? this.stat(p) : this.memory.lstat(this.norm(p));
  }
  async readdir(p) {
    return (await this.readdirWithFileTypes(p)).map((e) => e.name);
  }
  async readdirWithFileTypes(p) {
    const path = this.norm(p);
    if (path === "/") {
      const apps = [...((await this.listing("/")) ?? new Map()).keys()].map((name) => ({ name, isFile: false, isDirectory: true, isSymbolicLink: false }));
      return [...(await this.memory.readdirWithFileTypes("/")), ...apps].sort((a, b) => (a.name < b.name ? -1 : 1));
    }
    if (!this.remote(path)) return this.memory.readdirWithFileTypes(path);
    const names = await this.listing(path);
    if (!names) throw enoent("scandir", path);
    return [...names].map(([name, e]) => ({ name, isFile: !e.dir, isDirectory: e.dir, isSymbolicLink: false })).sort((a, b) => (a.name < b.name ? -1 : 1));
  }
  async rm(p, options) {
    const path = this.norm(p);
    if (!this.remote(path)) return this.memory.rm(path, options);
    const found = await this.entry(path);
    if (!found) {
      if (options?.force) return;
      throw enoent("rm", path);
    }
    // Made by this script and never saved: there is nothing to delete.
    const listed = await this.listings.get(path.slice(0, path.lastIndexOf("/")))?.catch(() => null);
    const saved = listed ? listed.has(path.slice(path.lastIndexOf("/") + 1)) : !(await this.fresh(path));
    if (this.held.get(path) && !saved) {
      this.held.delete(path);
      await ask({ op: "forget", path });
      return;
    }
    if (found.dir) throw refuse(path, "a folder of an app cannot be deleted; delete its files one by one");
    return this.hold(path, null);
  }
  async cp(from, to, options) {
    const [a, b] = [this.norm(from), this.norm(to)];
    if (!this.remote(a) && !this.remote(b)) return (await this.inFolder(b)).cp(a, b, options);
    if ((await this.stat(a)).isDirectory) {
      if (!options?.recursive) throw refuse(a, "is a directory (not copied)");
      if (!(await this.exists(b))) await this.mkdir(b, { recursive: true });
      for (const name of await this.readdir(a)) await this.cp(`${a}/${name}`, `${b}/${name}`, options);
      return;
    }
    return this.writeFile(b, await this.readFileBuffer(a));
  }
  async mv(from, to) {
    const [a, b] = [this.norm(from), this.norm(to)];
    if (!this.remote(a) && !this.remote(b)) return (await this.inFolder(b)).mv(a, b);
    await this.cp(a, b, { recursive: true });
    return this.rm(a, { recursive: true });
  }
  async mkdir(p, options) {
    const path = this.norm(p);
    if (!this.remote(path)) return this.memory.mkdir(path, options);
    if ((await this.entry(path))?.dir && options?.recursive) return;
    throw refuse(path, "an app's folders are fixed; ls shows them");
  }
  async chmod(p, mode) {
    if (!this.remote(this.norm(p))) return this.memory.chmod(this.norm(p), mode);
  }
  async utimes(p, atime, mtime) {
    if (!this.remote(this.norm(p))) return this.memory.utimes(this.norm(p), atime, mtime);
  }
  async symlink(target, p) {
    if (this.remote(this.norm(p)) || this.remote(this.memory.resolvePath(this.norm(p).replace(/\/[^/]*$/, "") || "/", target))) throw refuse(p, "links to an app's files are not supported");
    return this.memory.symlink(target, this.norm(p));
  }
  async link(from, to) {
    if (this.remote(this.norm(from)) || this.remote(this.norm(to))) throw refuse(to, "links to an app's files are not supported");
    return this.memory.link(this.norm(from), this.norm(to));
  }
  async readlink(p) {
    if (this.remote(this.norm(p))) throw Object.assign(new Error(`EINVAL: invalid argument, readlink '${p}'`), { code: "EINVAL" });
    return this.memory.readlink(this.norm(p));
  }
  async realpath(p) {
    const path = this.norm(p);
    if (!this.remote(path)) return this.memory.realpath(path);
    if (!(await this.entry(path))) throw enoent("realpath", path);
    return path;
  }
  resolvePath(base, path) {
    return this.memory.resolvePath(base, path);
  }
  getAllPaths() {
    return this.memory.getAllPaths();
  }
  // just-bash lays out /bin, /dev and /proc through these when the file system has them.
  mkdirSync(path, options) {
    return this.memory.mkdirSync(path, options);
  }
  writeFileSync(path, content, options) {
    return this.memory.writeFileSync(path, content, options);
  }
}

const clip = (text, max) =>
  text.length <= max
    ? text
    : `${text.slice(0, Math.floor(max * 0.8))}\n[... ${text.length - max} characters left out: narrow the output with jq, grep or head ...]\n${text.slice(-Math.floor(max * 0.2))}`;

async function run(job) {
  const fs = new SuiteFs(job.roots);
  const app = (name) =>
    defineCommand(name, async (args, ctx) => {
      await fs.flush();
      const r = await ask({ op: "run", argv: [name, ...args], stdin: Buffer.from(ctx.stdin, "latin1").toString("utf8") });
      // The command may have changed any of them.
      fs.texts.clear();
      fs.there.clear();
      fs.listings.clear();
      return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", exitCode: r.exitCode ?? 1 };
    });
  const lost = new Set();
  const stage = defineCommand(STAGE, async ([code, name]) => {
    lost.add(`${name} failed inside a pipe (exit ${code}), so what came after it worked on part of the answer or none`);
    return { stdout: "", stderr: "", exitCode: Number(code) };
  });
  const bash = new Bash({
    fs,
    cwd: "/tmp",
    env: { HOME: "/tmp" },
    commands: COMMANDS,
    customCommands: [...job.commands.map(app), stage, arith(lost), date, each, find, mktemp, ...greps, ...others, printf, sed, seq, stat, comm, cut, head, paste, sort, tac, tail, uniq, xargs, awk, jq, yq, csvjson, xan],
    // The process's memory, processor and time are what stop a script (`process.ts`). A count that runs out inside
    // a pipe ends that command half way, and the script goes on with part of the rows.
    executionLimits: { maxExecutionTimeMs: job.scriptMs, ...COUNTS },
    defenseInDepth: { enabled: "auto" },
  });
  bash.registerTransformPlugin(syntax);
  await fs.memory.mkdir("/tmp", { recursive: true });
  try {
    for (const [path, text] of Object.entries(job.files)) {
      const at = fs.resolvePath("/tmp", path);
      if (!fs.remote(at)) await fs.memory.mkdir(at.replace(/\/[^/]*$/, "") || "/", { recursive: true });
      await fs.writeFile(at, text);
    }
  } catch (error) {
    return { stdout: "", stderr: `${[...reasons].join("\n") || error.message}\n`, exitCode: 1 };
  }
  const r = await bash.exec(job.script, { rawScript: true });
  await fs.flush();
  return { stdout: clip(r.stdout, job.maxOutput), stderr: clip(r.stderr + [...reasons, ...lost].map((why) => `${why}\n`).join(""), 8_000), exitCode: r.exitCode || (lost.size ? 1 : 0) };
}

const lines = createInterface({ input: stdin });
// The server is gone, or has stopped listening: nothing here may outlive it.
lines.on("close", () => exit(0));
let started = false;
lines.on("line", (line) => {
  const message = JSON.parse(line);
  if (started) {
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
    return;
  }
  started = true;
  run(message)
    .catch((error) => ({ stdout: "", stderr: `${String(error?.message ?? error).slice(0, 500)}\n`, exitCode: 1 }))
    .then((done) => send({ op: "done", ...done }));
});
