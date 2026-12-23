import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Third-party ES modules served as they ship, for the browser to load as native modules. Bundled,
 * dhtmlx-gantt (~800 KB) was one module factory the main thread had to compile as the timeline mounted; as a
 * native module it streams and compiles off the main thread. Only the files named here, only at the installed
 * version (the URL carries it, so a response can be cached for good); nothing else under node_modules is reachable.
 */
const VENDOR: Record<string, { dir: string; files: readonly string[] }> = {
  // The timeline's engine (MIT from 10.x): one self-contained ES module.
  "dhtmlx-gantt": { dir: "codebase", files: ["dhtmlxgantt.es.js"] },
};

const versions = new Map<string, Promise<string | null>>();
const installed = (pkg: string) => {
  let v = versions.get(pkg);
  if (!v) {
    v = readFile(path.join(process.cwd(), "node_modules", pkg, "package.json"), "utf8")
      .then((s) => (JSON.parse(s) as { version?: string }).version ?? null).catch(() => null);
    versions.set(pkg, v);
  }
  return v;
};

// Next owns compression. Encoding the bytes here too leaves a gzip stream after browser decoding.
const bodies = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
const bodyOf = (file: string) => {
  let b = bodies.get(file);
  if (!b) {
    b = readFile(file).then((raw) => new Uint8Array(raw));
    b.catch(() => bodies.delete(file));
    bodies.set(file, b);
  }
  return b;
};

export async function GET(_req: Request, { params }: { params: Promise<{ pkg: string; version: string; file: string }> }): Promise<Response> {
  const { pkg, version, file } = await params;
  const entry = Object.hasOwn(VENDOR, pkg) ? VENDOR[pkg]! : null;
  if (!entry || !entry.files.includes(file) || version !== (await installed(pkg))) return new Response("Not found", { status: 404 });
  const raw = await bodyOf(path.join(process.cwd(), "node_modules", pkg, entry.dir, file));
  return new Response(raw, {
    headers: {
      "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}
