#!/usr/bin/env node
/**
 * After `next build`: bundles the process `foxden_shell` runs a script in, beside the standalone server,
 * because Next traces only what the server imports and nothing imports this one.
 * What the shell never uses (SQLite, Python, JavaScript, network) is a stub that throws, so a script that
 * finds a way to ask for one gets an error. The file is started once here, so an image whose shell cannot
 * start fails the build.
 */
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const standalone = join(app, ".next/standalone");
// The image builds this app at the root of its context, the checkout below products/admin.
const home = ["apps/auth", "products/admin/apps/auth"].map((dir) => join(standalone, dir)).find((dir) => existsSync(join(dir, "server.js")));
if (!home) throw new Error(`No standalone server under ${standalone}: run next build first.`);

const LEFT_OUT = ["sql.js", "typescript", "run", "guarded-fetch", "@mongodb-js/zstd", "node-liblzma"];
const leaveOut = {
  name: "leave-out",
  setup(b) {
    b.onResolve({ filter: /^[^./]/ }, ({ path }) => (LEFT_OUT.some((p) => path === p || path.startsWith(`${p}/`)) ? { path, namespace: "left-out" } : null));
    b.onLoad({ filter: /.*/, namespace: "left-out" }, ({ path }) => ({
      // CommonJS, so any name may be imported from it; the error comes when one is used.
      contents: `const no = () => { throw new Error(${JSON.stringify(`${path} is not part of the shell`)}); }; module.exports = new Proxy(no, { get: (_, key) => (key === "__esModule" ? undefined : no) });`,
      loader: "js",
    }));
  },
};

const outfile = join(home, "foxden-shell.mjs");
await build({
  entryPoints: [join(app, "src/suite-mcp/shell/child.mjs")],
  outfile,
  bundle: true,
  minify: true,
  platform: "node",
  format: "esm",
  target: "node22",
  legalComments: "inline",
  plugins: [leaveOut],
  banner: { js: 'import { createRequire as shellRequire } from "node:module"; const require = shellRequire(import.meta.url);' },
  logLevel: "warning",
});

const job = { script: "echo '{\"a\":[1,2]}' | jq -c .a; printf 'b: 3\\n' | yq '.c.d=.b' | yq .c.d", files: {}, roots: [], commands: ["foxden"], scriptMs: 5_000, maxOutput: 1_000 };
const child = spawn(process.execPath, ["--permission", `--allow-fs-read=${outfile}`, outfile], { env: {}, timeout: 60_000 });
// Its input stays open: the shell ends when that closes.
child.stdin.write(`${JSON.stringify(job)}\n`);
let said = "";
for (const from of [child.stdout, child.stderr]) from.on("data", (chunk) => {
  said += chunk;
  if (said.includes('"op":"done"')) child.stdin.end();
});
await new Promise((resolve) => child.on("close", resolve));
if (!said.includes('"stdout":"[1,2]\\n3\\n"')) throw new Error(`The shell does not start:\n${said}`);
console.log(`foxden shell: ${outfile} (${(statSync(outfile).size / 1024 / 1024).toFixed(1)} MB)`);
