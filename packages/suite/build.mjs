/**
 * The suite image's build steps (packages/suite/Dockerfile), plain Node so every product image can run them:
 *
 *   node build.mjs runtime <file>             on the suite's base: the runtime every product must have been built for
 *   node build.mjs capture <out-dir> <root>   in a product's own image: the environment the image declares
 *                                             (env.json), the runtime its native modules were built for
 *                                             (runtime.json) and what its migrations are (migrations, one line:
 *                                             box/roll.sh compares it with the running build's)
 *   node build.mjs check <file> <dir>         there too: refuses a product whose runtime is not the suite's
 *   node build.mjs relocate <app-dir> <to>    there too: rewrites the build root Next's standalone server recorded
 *                                             (`<app-dir>`) to where the product will live, so its server finds its
 *                                             own files
 *
 * Why `check` is a hard stop: a product's node_modules holds native modules (argon2, sharp, the Postgres driver's
 * optional bindings) compiled for its image's libc and Node ABI. Copied into a base with another libc or another
 * ABI they fail at first import, which is a product down on a box, not a build that went red.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

/** Keys of the build container's environment that describe the container, not the product image. */
const NOT_THE_IMAGES = new Set(["HOME", "HOSTNAME", "PATH", "PWD", "OLDPWD", "SHLVL", "TERM", "USER", "_"]);
/** Docker hands its predefined proxy build arguments to every RUN: the builder's network, never the image's. */
const BUILD_PROXY = new Set(["HTTP_PROXY", "HTTPS_PROXY", "FTP_PROXY", "NO_PROXY", "ALL_PROXY"]);

/** The keys Next's standalone server.js records with the absolute build root. */
const ROOT_KEYS = ["outputFileTracingRoot", "repoRoot", "root", "appDir"];

export function imageEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !NOT_THE_IMAGES.has(key) && !BUILD_PROXY.has(key.toUpperCase())).sort(([a], [b]) => a.localeCompare(b)));
}

export function runtimeFacts({ versions, alpineRelease }) {
  return { node: versions.node, modules: versions.modules, libc: alpineRelease === null ? "glibc" : "musl", alpine: alpineRelease };
}

/** Why `product`'s runtime cannot run in `suite`'s, or null when it can. */
export function mismatch(product, suite) {
  if (product.libc !== suite.libc) return `built on ${product.libc}, the suite image is ${suite.libc}`;
  if (product.modules !== suite.modules) {
    return `built for Node ${product.node} (ABI ${product.modules}), the suite image runs Node ${suite.node} (ABI ${suite.modules})`;
  }
  return null;
}

/** `text` with every recorded build root `from` replaced by `to`; returns the text and how many it replaced. */
export function relocate(text, from, to) {
  let count = 0;
  const re = new RegExp(`"(${ROOT_KEYS.join("|")})":"${from.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}"`, "g");
  const out = text.replace(re, (_, key) => {
    count += 1;
    return `"${key}":"${to}"`;
  });
  return { text: out, count };
}

/**
 * One value for the migrations under `root` (every `.sql` file outside node_modules and Next's build, by path and
 * content), or "none" when there is no such file: two builds with the same value migrate nothing between them.
 */
export function migrationsFingerprint(root) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".sql")) files.push(path);
    }
  };
  walk(root);
  if (files.length === 0) return "none";
  const hash = createHash("sha256");
  for (const path of files.sort()) hash.update(`${relative(root, path)}\0${createHash("sha256").update(readFileSync(path)).digest("hex")}\n`);
  return hash.digest("hex");
}

function readAlpine() {
  return existsSync("/etc/alpine-release") ? readFileSync("/etc/alpine-release", "utf8").trim() : null;
}

function main([cmd, ...args]) {
  const here = () => runtimeFacts({ versions: process.versions, alpineRelease: readAlpine() });
  if (cmd === "runtime") {
    writeFileSync(args[0], JSON.stringify(here()) + "\n");
    return 0;
  }
  if (cmd === "capture") {
    const [out, root] = args;
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "env.json"), JSON.stringify(imageEnv(process.env), null, 2) + "\n");
    writeFileSync(join(out, "runtime.json"), JSON.stringify(here()) + "\n");
    writeFileSync(join(out, "migrations"), migrationsFingerprint(root) + "\n");
    return 0;
  }
  if (cmd === "check") {
    const [suite, product] = [args[0], join(args[1], "runtime.json")].map((file) => JSON.parse(readFileSync(file, "utf8")));
    const why = mismatch(product, suite);
    if (why) {
      console.error(`suite image: this product cannot run here: ${why}. Build its image from a main that uses the suite's Node pin.`);
      return 1;
    }
    console.log(`suite image: runs here (Node ${product.node}, ${product.libc})`);
    return 0;
  }
  if (cmd === "relocate") {
    const [appDir, to] = args;
    let total = 0;
    for (const file of ["server.js", ".next/required-server-files.json"]) {
      const path = join(appDir, file);
      if (!existsSync(path)) continue;
      const { text, count } = relocate(readFileSync(path, "utf8"), appDir, to);
      if (count > 0) writeFileSync(path, text);
      total += count;
    }
    console.log(`suite image: ${appDir}: ${total} recorded build root(s) moved to ${to}`);
    return 0;
  }
  console.error("usage: node build.mjs runtime <file> | capture <out> <root> | check <file> <dir> | relocate <app-dir> <to>");
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2)));
