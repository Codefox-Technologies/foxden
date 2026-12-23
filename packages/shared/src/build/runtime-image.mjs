#!/usr/bin/env node
/**
 * The runtime half of every product image, run in the build stage after `next build`. It lays out:
 * <out>/node_modules: Next's traced modules, plus every package an --entry imports with its dependencies, whole,
 * at the install's own paths and symlinks.
 * <out>/app: the app's files, then the standalone server over them, .next/static, and a package.json whose `next
 * start` runs `node server.js`.
 * Usage: node packages/shared/src/build/runtime-image.mjs --out /runtime --entry scripts/db-migrate.mjs --package
 * tsx
 * --app DIR: the app (its node_modules and tsconfig.json); default cwd
 * --base DIR: the install's root when it is above the app (a pnpm workspace); default the app
 * --entry FILE: a file a runtime command starts from (repeatable, a glob is expanded)
 * --package NAME: a package a command needs that no import names (repeatable)
 * --modules-only: write <out>/node_modules only
 * --list: print what would ship, copy nothing
 * Without --modules-only the app needs `output: "standalone"` and a flat layout (server.js at the standalone
 * root).
 * `serverExternalPackages` ship whole: Next's tracing misses a file a package loads by a computed path (a PDF
 * worker, a WASM blob).
 * Every root package must resolve from the app's own node_modules, the only one at runtime. One the app does not
 * install fails the build here rather than the worker at its first start.
 * Node builtins only, plus esbuild from the app's install when --entry is used.
 */

import { builtinModules, createRequire } from "node:module";
import {
  cpSync,
  globSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const BUILTINS = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));

/** Never read by a running server, and most of a package's weight after its code. */
const DROP_FILE = /\.(map|d\.ts|d\.mts|d\.cts|tsbuildinfo)$/;

/** Never shipped, whatever depends on them: Next's compiler binaries, 100+ MB, used by `next build` only. */
const NEVER_SHIP = /^@next\/swc-/;

/** Left out of <out>/app: installs, tests and build output (the standalone copy goes in instead). */
const DROP_APP_DIR = new Set(["node_modules", ".next", ".git", "tests", "__tests__", "coverage", ".turbo"]);
const DROP_APP_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

export function parseArgs(argv) {
  const opts = { app: process.cwd(), base: null, out: null, entries: [], packages: [], modulesOnly: false, list: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--app") opts.app = value();
    else if (a === "--base") opts.base = value();
    else if (a === "--out") opts.out = value();
    else if (a === "--entry") opts.entries.push(value());
    else if (a === "--package") opts.packages.push(value());
    else if (a === "--modules-only") opts.modulesOnly = true;
    else if (a === "--list") opts.list = true;
    else throw new Error(`unknown argument ${a}`);
  }
  opts.app = resolve(opts.app);
  opts.base = opts.base ? resolve(opts.base) : opts.app;
  if (!opts.list && !opts.out) throw new Error("--out is required (or --list)");
  if (opts.out) opts.out = resolve(opts.out);
  return opts;
}

/** `@scope/name/sub/path` -> `@scope/name`; `name/sub` -> `name`. */
export function packageName(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

export function isBare(specifier) {
  return !(
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("#") ||
    /^[a-z]+:/i.test(specifier) && !specifier.startsWith("node:") ||
    BUILTINS.has(specifier) ||
    BUILTINS.has(specifier.split("/")[0])
  );
}

/** A pattern that matches nothing is an error: it names a file the image no longer has. */
export function expandEntries(app, entries) {
  return entries.flatMap((e) => {
    const files = /[*?{[]/.test(e) ? globSync(e, { cwd: app }).sort() : [e];
    if (files.length === 0) throw new Error(`--entry ${e} matches no file`);
    return files.map((f) => resolve(app, f));
  });
}

/** A direct dependency (npm hoists a transitive one too), or pnpm's hidden hoist. */
function resolveEsbuild(app) {
  const require = createRequire(join(app, "package.json"));
  try {
    return require.resolve("esbuild");
  } catch {
    return require.resolve("esbuild", { paths: [join(app, "node_modules", ".pnpm", "node_modules")] });
  }
}

/** The bare packages the entries import, by esbuild's reading of them. */
export async function importedPackages(app, entries, esbuild) {
  if (entries.length === 0) return new Map();
  esbuild ??= await import(resolveEsbuild(app));
  const found = new Map(); // package -> first importer, for the error message
  // Not `packages: "external"`: it is applied before tsconfig paths, so an alias would count as a package. Not the
  // metafile's external imports: they list type-only imports esbuild dropped.
  // A bare import is a package when it resolves into a node_modules, or does not resolve at all.
  const externalPackages = {
    name: "external-packages",
    setup(build) {
      build.onResolve({ filter: /^[^./]/ }, async (args) => {
        if (args.pluginData?.inner || !isBare(args.path)) return undefined;
        const r = await build.resolve(args.path, {
          kind: args.kind,
          importer: args.importer,
          resolveDir: args.resolveDir,
          pluginData: { inner: true },
        });
        if (r.errors.length === 0 && !r.path.includes(`${sep}node_modules${sep}`)) return r;
        const name = packageName(args.path);
        if (!found.has(name)) found.set(name, relative(app, args.importer));
        return { path: args.path, external: true };
      });
    },
  };
  const tsconfig = join(app, "tsconfig.json");
  await esbuild.build({
    absWorkingDir: app,
    entryPoints: expandEntries(app, entries),
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    plugins: [externalPackages],
    outdir: "/nonexistent",
    logLevel: "silent",
    jsx: "automatic",
    ...(existsSync(tsconfig) ? { tsconfig } : {}),
    loader: {
      ".json": "json",
      ".sql": "text",
      ".md": "text",
      ".txt": "text",
      ".html": "text",
      ".svg": "text",
      ".css": "empty",
      ".png": "empty",
      ".jpg": "empty",
      ".woff": "empty",
      ".woff2": "empty",
      ".ttf": "empty",
      ".node": "empty",
    },
  });
  return found;
}

/**
 * The first `node_modules/<name>` on the way up that holds a package.json: the path as found (maybe a symlink) and
 * its real directory.
 */
export function findPackage(name, fromDir, stopAt) {
  for (let d = fromDir; ; d = dirname(d)) {
    const candidate = join(d, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) {
      return { path: candidate, real: realpathSync(candidate) };
    }
    if (d === stopAt || d === dirname(d)) return null;
  }
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/**
 * Each entry is a real directory to copy and the path (relative to the app) it sits at; `links` are pnpm's
 * symlinks, recreated as they are.
 */
export function closure(app, roots, base = app) {
  // A package's dependencies are found from its real directory, so the roots they are measured against must be real
  // too.
  app = realpathSync(app);
  base = realpathSync(base);
  const packages = new Map(); // real dir -> relative path to copy it to
  const links = new Map(); // relative symlink path -> its target, verbatim
  const missing = [];

  const place = (found) => {
    // A symlink (pnpm) is recreated where it was, and its target copied at its own real path, so the relative target
    // still lands.
    const rel = relative(base, found.path);
    if (lstatSync(found.path).isSymbolicLink()) links.set(rel, readlinkSync(found.path));
    const realRel = relative(base, found.real);
    if (realRel.startsWith("..")) throw new Error(`${found.path} resolves outside ${base} (${found.real}); pass --base`);
    if (packages.has(found.real)) return false;
    packages.set(found.real, realRel);
    return true;
  };

  const visit = (found) => {
    if (!place(found)) return;
    const pkg = readJson(join(found.real, "package.json"));
    const optional = new Set([
      ...Object.keys(pkg.optionalDependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
    ]);
    const names = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...optional,
    ]);
    for (const name of names) {
      if (NEVER_SHIP.test(name)) continue;
      const dep = findPackage(name, found.real, base);
      if (dep) visit(dep);
      else if (!optional.has(name)) missing.push(`${name} (a dependency of ${pkg.name})`);
    }
  };

  for (const [name, importer] of roots) {
    const found = findPackage(name, app, app);
    if (!found) {
      throw new Error(
        `${name} is needed at runtime (${importer}) but is not installed in ${app}. ` +
          "Add it to the app's dependencies; packages/shared's own install is not in the image.",
      );
    }
    // A root is reached through the app's top-level node_modules entry.
    visit(found);
  }
  return { packages, links, missing };
}

function copyPackage(real, dest) {
  cpSync(real, dest, {
    recursive: true,
    force: true,
    verbatimSymlinks: true,
    filter: (src) => {
      if (src === real) return true;
      const rel = relative(real, src);
      // Nested installs are copied when (and only if) something resolves them.
      if (rel === "node_modules" || rel.startsWith(`node_modules${sep}`)) return false;
      return !DROP_FILE.test(src);
    },
  });
}

function link(out, rel, target) {
  const at = join(out, rel);
  mkdirSync(dirname(at), { recursive: true });
  try {
    const existing = readlinkSync(at);
    if (existing === target) return;
    rmSync(at, { recursive: true, force: true });
  } catch {
    if (existsSync(at)) return; // a real directory already holds it
  }
  symlinkSync(target, at);
}

/** So `npx tsx` finds the local copy instead of asking the registry. */
function binLinks(app, out, roots, base) {
  for (const name of roots.keys()) {
    const found = findPackage(name, app, app);
    const pkg = readJson(join(found.real, "package.json"));
    const bins = typeof pkg.bin === "string" ? { [name.split("/").pop()]: pkg.bin } : pkg.bin ?? {};
    for (const [bin, file] of Object.entries(bins)) {
      link(out, join(relative(base, app), "node_modules", ".bin", bin), join("..", name, file));
    }
  }
}

/** The standalone server reads PORT and HOSTNAME from the environment, not flags. */
export function standaloneScripts(scripts = {}) {
  const out = {};
  for (const [name, cmd] of Object.entries(scripts)) {
    out[name] = cmd.replace(/\bnext start((?:\s+(?:-p|--port|-H|--hostname)(?:\s+|=)\S+)*)/, (_, flags) => {
      const env = [];
      const port = flags.match(/(?:-p|--port)(?:\s+|=)(\S+)/);
      const host = flags.match(/(?:-H|--hostname)(?:\s+|=)(\S+)/);
      if (port) env.push(`PORT=${port[1]}`);
      if (host) env.push(`HOSTNAME=${host[1]}`);
      return [...env, "node server.js"].join(" ");
    });
  }
  return out;
}

function copyAppFiles(app, dest) {
  cpSync(app, dest, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (src) => {
      if (src === app) return true;
      const base = src.slice(src.lastIndexOf(sep) + 1);
      if (DROP_APP_FILE.test(base)) return false;
      return !(DROP_APP_DIR.has(base) && lstatSync(src).isDirectory());
    },
  });
}

function duBytes(dir) {
  let total = 0;
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) total += statSync(p).size;
    }
  };
  if (existsSync(dir)) walk(dir);
  return total;
}

export async function main(argv) {
  const opts = parseArgs(argv);
  const { app, out } = opts;
  const standalone = join(app, ".next", "standalone");

  const roots = await importedPackages(app, opts.entries);
  for (const name of opts.packages) if (!roots.has(name)) roots.set(name, "--package");

  if (!opts.modulesOnly) {
    if (opts.base !== app) throw new Error("--base is for --modules-only (a standalone app is its own install)");
    if (!existsSync(join(standalone, "server.js"))) {
      throw new Error(
        `${standalone}/server.js is missing: build with output: "standalone", from the app's own directory`,
      );
    }
    const required = readJson(join(app, ".next", "required-server-files.json"));
    for (const name of required.config?.serverExternalPackages ?? []) {
      if (!roots.has(name) && findPackage(name, app, app)) roots.set(name, "serverExternalPackages");
    }
  }

  const { packages, links, missing } = closure(app, roots, opts.base);
  for (const m of missing) console.warn(`runtime-image: not installed, skipped: ${m}`);

  if (opts.list) {
    let bytes = 0;
    for (const real of packages.keys()) bytes += duBytes(real);
    console.log(`roots: ${[...roots.keys()].sort().join(" ")}`);
    console.log(`packages: ${packages.size}, ${(bytes / 1e6).toFixed(1)} MB before dropping maps and .d.ts`);
    for (const rel of [...packages.values()].sort()) console.log(`  ${rel}`);
    return;
  }

  rmSync(out, { recursive: true, force: true });
  const modules = join(out, "node_modules");
  mkdirSync(modules, { recursive: true });

  if (!opts.modulesOnly) {
    if (existsSync(join(standalone, "node_modules"))) {
      cpSync(join(standalone, "node_modules"), modules, { recursive: true, verbatimSymlinks: true });
    }
  }
  for (const [real, rel] of packages) copyPackage(real, join(out, rel));
  for (const [rel, target] of links) link(out, rel, target);
  binLinks(app, out, roots, opts.base);

  if (!opts.modulesOnly) {
    const dest = join(out, "app");
    copyAppFiles(app, dest);
    cpSync(standalone, dest, {
      recursive: true,
      force: true,
      verbatimSymlinks: true,
      filter: (src) => relative(standalone, src) !== "node_modules",
    });
    cpSync(join(app, ".next", "static"), join(dest, ".next", "static"), { recursive: true });
    // Never ship a dotenv file the build saw; the runtime environment is the only source of configuration.
    for (const f of readdirSync(dest)) if (/^\.env/.test(f)) rmSync(join(dest, f));
    const pkg = readJson(join(app, "package.json"));
    pkg.scripts = standaloneScripts(pkg.scripts);
    delete pkg.devDependencies;
    writeFileSync(join(dest, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  }

  console.log(
    `runtime-image: ${roots.size} root packages, ${packages.size} packages, ` +
      `node_modules ${(duBytes(modules) / 1e6).toFixed(1)} MB` +
      (opts.modulesOnly ? "" : `, app ${(duBytes(join(out, "app")) / 1e6).toFixed(1)} MB`),
  );
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("runtime-image.mjs")) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(`runtime-image: ${err.message}`);
    process.exit(1);
  });
}
