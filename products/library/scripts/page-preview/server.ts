/**
 * The server behind `scripts/page-preview.ts` and `scripts/seal-probe.ts`: something a save would hold, served in
 * the three places the Library shows an interactive page, by the Library's own code. See page-preview.ts for what
 * is the Library's own here and what is written again.
 */
import { createHash, randomBytes } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { findCredentials } from "@codefox/shared/files/credentials.ts";
import { build } from "esbuild";
import JSZip from "jszip";
import { frameFolder, frameGuardPolicy, framePath, frameSrc, mediaPath } from "@/lib/artifacts/csp";
import { folderPath } from "@/lib/artifacts/folder";
import type { ServedAsset } from "@/lib/artifacts/inline";
import { analyseArtifact, byPathAlone, isMedia, keptPaths, keptType, scansAsText, scanText, unnamedPaths } from "@/lib/artifacts/parse";
import { asksAsMedia, mediaResponse } from "@/lib/artifacts/media";
import { frameNotFound, frameResponse } from "@/lib/artifacts/serve";
import { unpackArtifact } from "@/lib/artifacts/zip";
import { artifactSettings, parseEnv } from "@/lib/config/env";
import type { ArtifactSection, DroppedReference, FrameBase, FrameMode } from "@/lib/db/schema";
import { EXTRACT_MAX_BYTES } from "@/lib/files/extract";
import type { Place, PreviewPage } from "./host";

export const PLACES: Record<Place, { base: FrameBase; says: string }> = {
  page: { base: "app", says: "its own page, to a member" },
  item: { base: "rooms", says: "an item opened from a custom room" },
  room: { base: "rooms", says: "a custom room's front page" },
};
const isPlace = (s: string): s is Place => Object.hasOwn(PLACES, s);

// The Library's own limits, with an operator's settings where the environment has them. Its environment insists on
// three keys nothing here uses.
const LIMITS = ["LIBRARY_ARTIFACT_INLINE_KB", "LIBRARY_ARTIFACT_MAX_FILES", "LIBRARY_MAX_FILE_MB", "LIBRARY_FRAME_TOKEN_SECONDS", "LIBRARY_MEDIA_TOKEN_HOURS"];
export const settings = artifactSettings(
  parseEnv({ DATABASE_URL: "postgres://unused", BASE_URL: "http://localhost", APP_SECRET: randomBytes(32).toString("hex"), ...Object.fromEntries(LIMITS.map((k) => [k, process.env[k]])) }),
);

/** What the save's answer tells its author (lib/artifacts/write.ts `ArtifactSaved`). */
export interface SaveNotes {
  /** Every file the version holds beside its HTML. */
  kept: string[];
  /** Kept scripts, stylesheets and fonts that nothing in the page names, which so never load. */
  unnamed: string[];
  byPath: string[];
  /** How it is shown: a sheet as tall as its content, or (an app) a window the size of the screen. */
  frame: "sheet" | "window";
  dropped: DroppedReference[];
  sections: ArtifactSection[];
  readerFields: string[];
  unknownReaderFields: string[];
  credentialFlagged: boolean;
}

export interface Saved {
  html: string;
  assets: Map<string, ServedAsset>;
  bytes: Map<string, Buffer>;
  notes: SaveNotes;
}

export type Loaded = { ok: true; saved: Saved } | { ok: false; message: string };

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/**
 * What a save of this upload would hold: the Library's own rule for what a folder keeps (`keptPaths` in parse.ts),
 * with no version before it, and its own for which files a scan for credentials reads (`scansAsText`).
 */
export async function save(upload: Buffer): Promise<Loaded> {
  const unpacked = await unpackArtifact(upload, settings);
  if ("ok" in unpacked) return unpacked;
  const given = new Map(unpacked.files.map((f) => [f.path, f.bytes]));
  const analysis = analyseArtifact(unpacked.html, new Set(given.keys()), (p) => given.get(p)?.toString("utf8") ?? null);
  const kept = keptPaths(given.keys(), [], analysis.used, unpacked.whole);
  const assets = new Map<string, ServedAsset>();
  const bytes = new Map<string, Buffer>();
  let flagged = findCredentials(unpacked.html).length > 0;
  for (const p of kept) {
    const type = keptType(p);
    const b = given.get(p)!;
    const hash = sha(b);
    assets.set(p, { path: p, hash, contentType: type.contentType, size: b.length, category: type.category });
    bytes.set(hash, b);
    if (b.length <= EXTRACT_MAX_BYTES && scansAsText(type.category, type.contentType) && findCredentials(scanText(b)).length > 0) flagged = true;
  }
  const notes: SaveNotes = {
    kept,
    unnamed: unnamedPaths(kept, analysis.used),
    byPath: byPathAlone(kept, analysis.used),
    frame: analysis.window ? "window" : "sheet",
    dropped: analysis.dropped,
    sections: analysis.sections,
    readerFields: analysis.readerFields,
    unknownReaderFields: analysis.unknownReaderFields,
    credentialFlagged: flagged,
  };
  return { ok: true, saved: { html: unpacked.html, assets, bytes, notes } };
}

/** What is previewed: its name, and what a save of it would hold now. */
export interface Source {
  title: string;
  load: () => Promise<Loaded>;
}

/** A folder as the zip a save takes, so the Library's own reader decides what is in it. Read again when a file changes. */
export function folderSource(folder: string): Source {
  let last: { stamp: string; loaded: Loaded } | null = null;
  const load = async (): Promise<Loaded> => {
    const entries = (await readdir(folder, { recursive: true, withFileTypes: true })).filter((e) => e.isFile());
    const files = await Promise.all(
      entries.map(async (e) => {
        const full = path.join(e.parentPath, e.name);
        const s = await stat(full);
        return { full, name: path.relative(folder, full).split(path.sep).join("/"), stamp: `${s.size} ${s.mtimeMs}` };
      }),
    );
    files.sort((a, b) => (a.name < b.name ? -1 : 1));
    const stamp = files.map((f) => `${f.name} ${f.stamp}`).join("\n");
    if (last?.stamp === stamp) return last.loaded;
    let loaded: Loaded = { ok: false, message: "The folder is empty: an interactive page needs an index.html at its top, beside the files it uses." };
    if (files.length) {
      const zip = new JSZip();
      for (const f of files) zip.file(f.name, await readFile(f.full));
      loaded = await save(await zip.generateAsync({ type: "nodebuffer" }));
    }
    last = { stamp, loaded };
    return loaded;
  };
  return { title: path.basename(folder), load };
}

export function say(notes: SaveNotes): string {
  const list = (title: string, items: string[]) => (items.length ? [`${title} (${items.length}):`, ...items.map((i) => `  ${i}`)] : []);
  return [
    ...list("A save keeps index.html and", notes.kept),
    ...(notes.kept.length ? [] : ["A save keeps index.html alone."]),
    ...list("Kept, but nothing in the page names them, so they never load", notes.unnamed),
    ...list("Not named in the page, but its script can load each by its path, and so can anyone the page is shown to", notes.byPath),
    notes.frame === "window" ? "It says it is an app: it is shown in a window the size of the screen, and scrolls within it." : "It is shown as a sheet as tall as its content (an app says <html data-frame=\"window\">).",
    ...list("Named in the page and left out when it is shown", notes.dropped.map((d) => `${d.ref} (${d.why})`)),
    ...list("Reader fields the Library does not fill", notes.unknownReaderFields),
    ...(notes.credentialFlagged ? ["It may hold a credential: the version would be flagged, and held from an agent until someone clears it."] : []),
  ].join("\n");
}

interface Grant {
  saved: Saved;
  base: FrameBase;
  mode: FrameMode;
  mediaToken: string;
  at: number;
  spent: boolean;
  /** The frame was served as its folder's page, so its files answer by name beside it. */
  inFolder?: boolean;
}

/** What was saved, as the store the Library reads a file's bytes from. */
const inMemory = (saved: Saved) => ({
  read: async (hash: string, range?: { start: number; end: number }) => {
    const all = saved.bytes.get(hash)!;
    return Readable.from([range ? all.subarray(range.start, range.end + 1) : all]);
  },
});

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const html = (body: string) => new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

async function hostBundle(): Promise<{ js: string; css: string }> {
  const out = await build({
    entryPoints: [path.join(__dirname, "host.tsx")],
    bundle: true,
    write: false,
    outdir: "/",
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    minify: true,
    // The brand and shared packages are reached through this product's own links to them, as Next reaches them.
    preserveSymlinks: true,
    alias: { "@": path.join(__dirname, "../..") },
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "warning",
  });
  const file = (ext: string) => out.outputFiles.find((f) => f.path.endsWith(ext))!.text;
  return { js: file(".js"), css: file(".css") };
}

/** Serves `source` in the three places, on `hostname:port` (0: any free port). `log` hears what a watching person would want to. */
export async function serve({ title, load }: Source, hostname: string, port: number, log: (line: string) => void) {
  const bundle = await hostBundle();
  const frames = new Map<string, Grant>();
  const media = new Map<string, Grant>();
  let told = "";

  const shell = (head: string, body: string) =>
    html(`<!doctype html>\n<html lang="en-GB" data-den="v9"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${head}<link rel="stylesheet" href="/_preview/host.css"></head><body>${body}</body></html>`);

  async function answer(request: Request, url: URL): Promise<Response> {
    const origin = url.origin;
    const origins = { app: origin, rooms: origin };
    const at = url.pathname;

    if (at === "/") {
      const loaded = await load();
      const places = Object.entries(PLACES).map(([p, { says }]) => `<li><a href="/${p}">/${p}</a>: as ${says}</li>`).join("");
      return shell(`<title>${escapeHtml(title)} · preview</title>`, `<main class="lib-page"><h1>${escapeHtml(title)}</h1><p class="lib-muted">As the Library will show it.</p><ul>${places}</ul><pre>${escapeHtml(loaded.ok ? say(loaded.saved.notes) : loaded.message)}</pre></main>`);
    }
    if (at === "/_preview/host.js") return new Response(bundle.js, { headers: { "content-type": "text/javascript; charset=utf-8" } });
    if (at === "/_preview/host.css") return new Response(bundle.css, { headers: { "content-type": "text/css; charset=utf-8" } });
    if (at === "/favicon.ico") return new Response(null, { status: 204 });

    const place = at.slice(1);
    if (isPlace(place)) {
      const page: PreviewPage = { place, title, guard: frameGuardPolicy(origins) };
      return shell(`<title>${escapeHtml(title)}</title>`, `<div id="root"></div><script id="preview" type="application/json">${JSON.stringify(page).replace(/</g, "\\u003c")}</script><script src="/_preview/host.js"></script>`);
    }

    // The page asks for a frame as it draws one (lib/artifacts/frames.ts): a link that works once.
    if (at === "/_preview/frame" && request.method === "POST") {
      const asked = (await request.json()) as { place?: string };
      if (!asked.place || !isPlace(asked.place)) return json({ error: "No such place." }, 400);
      const loaded = await load();
      const said = loaded.ok ? say(loaded.saved.notes) : loaded.message;
      if (said !== told) log(`\n${(told = said)}\n`);
      if (!loaded.ok) return json({ error: loaded.message });
      const grant: Grant = { saved: loaded.saved, base: PLACES[asked.place].base, mode: "scripts", mediaToken: randomBytes(24).toString("base64url"), at: Date.now(), spent: false };
      const token = randomBytes(24).toString("base64url");
      frames.set(token, grant);
      media.set(grant.mediaToken, grant);
      return json({ src: frameSrc(origins, grant.base, token), token, mode: grant.mode });
    }
    // A frame the page tore down. In the Library a report from someone who can edit the page switches the version's
    // scripts off for everyone; from a reader it is written down, and the frame stays stopped. Here it stays stopped.
    if (at === "/_preview/report" && request.method === "POST") {
      const { token } = (await request.json()) as { token?: string };
      const grant = token ? frames.get(token) : undefined;
      if (grant) log(`Stopped: the frame ${grant.base === "app" ? "on its own page" : "in a room"} loaded a second time or tried to leave.`);
      return json({});
    }

    // The frame and its files. What is written again here is only who may ask: a frame link's one use and how long
    // its media and its folder stay open, which the Library reads from its database (frame-token.ts). What is then
    // answered is the Library's own: `frameResponse` (serve.ts), `mediaResponse` (media.ts), `folderPath` (folder.ts).
    for (const base of ["app", "rooms"] as const) {
      if (at.startsWith(framePath(base))) {
        const [token = "", ...rest] = at.slice(framePath(base).length).split("/");
        const grant = frames.get(token);
        if (!grant || grant.base !== base) return frameNotFound();
        const inFolder = rest.length === 1 && rest[0] === "index.html";
        if (!rest.length || inFolder) {
          if (request.headers.get("sec-fetch-dest") !== "iframe" || grant.spent || Date.now() - grant.at > settings.frameTtlMs) return frameNotFound();
          grant.spent = true;
          grant.inFolder = inFolder;
          return frameResponse(
            { html: grant.saved.html, assets: grant.saved.assets, read: async (hash) => grant.saved.bytes.get(hash)!, mediaUrl: (hash) => `${mediaPath(base)}${grant.mediaToken}/${hash}`, inlineMaxBytes: settings.inlineMaxBytes, mode: grant.mode, folder: inFolder ? frameFolder(origins, base, token) : null },
            origins,
            base,
          );
        }
        // A file of its folder, by name: as the router would hand the path over, a segment at a time, decoded.
        let segments: string[] = [];
        try {
          segments = rest.map((r) => decodeURIComponent(r));
        } catch {}
        const asset = grant.saved.assets.get(folderPath(segments) ?? "");
        if (!asksAsMedia(request) || !grant.spent || !grant.inFolder || Date.now() - grant.at > settings.mediaTtlMs || !asset) return frameNotFound();
        return mediaResponse(inMemory(grant.saved), asset, request);
      }
      if (at.startsWith(mediaPath(base))) {
        const [token = "", hash = ""] = at.slice(mediaPath(base).length).split("/");
        const grant = media.get(token);
        const asset = grant && [...grant.saved.assets.values()].find((a) => a.hash === hash && isMedia(a.category));
        if (!asksAsMedia(request) || !grant || grant.base !== base || !grant.spent || Date.now() - grant.at > settings.mediaTtlMs || !asset) return frameNotFound();
        return mediaResponse(inMemory(grant.saved), asset, request);
      }
    }
    return frameNotFound();
  }

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      // Built inside the promise, so a request no browser sends (a method or an address that cannot be read) is a 500, not the end of the server.
      Promise.resolve()
        .then(() => {
          const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
          const headers = new Headers(Object.entries(req.headers).flatMap(([k, v]) => (typeof v === "string" ? [[k, v] as [string, string]] : [])));
          return answer(new Request(url, { method: req.method, headers, body: req.method === "POST" ? Buffer.concat(chunks) : undefined }), url);
        })
        .catch((e: unknown) => new Response(e instanceof Error ? e.message : String(e), { status: 500, headers: { "content-type": "text/plain; charset=utf-8" } }))
        .then(async (r) => {
          res.writeHead(r.status, Object.fromEntries(r.headers));
          res.end(req.method === "HEAD" ? undefined : Buffer.from(await r.arrayBuffer()));
        });
    });
  });
  await new Promise<void>((ok, refused) => server.once("error", refused).listen(port, hostname, ok));
  const address = server.address() as { port: number };
  const first = await load();
  console.log(`\n${(told = first.ok ? say(first.saved.notes) : first.message)}\n`);
  return { server, port: address.port, load };
}
