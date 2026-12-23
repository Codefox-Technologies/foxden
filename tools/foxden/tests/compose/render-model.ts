/**
 * Tiny harness for suite-e2e.sh: runs the real src/stack/suite.ts so the shell test never re-implements it.
 *   render <id> <legacyProject> <profilesCSV> [secret...]   model JSON on stdin; file text on stdout, services on stderr
 *   root <id:dir>...                                         the suite's compose.yml (rootCompose)
 *   env                                                      the suite's .env with no builds yet (suiteEnv)
 */
import type { Manifest } from "../../src/manifest/schema.ts";
import { renderProduct, rootCompose, suiteEnv } from "../../src/stack/suite.ts";

const [mode, ...args] = process.argv.slice(2);

if (mode === "render") {
  const [id = "", project = "", profiles = "", ...secrets] = args;
  const manifest = { id, name: id, stack: { name: project } } as unknown as Manifest;
  const model: unknown = JSON.parse(await Bun.stdin.text());
  const out = renderProduct({ manifest, model, profiles: profiles.split(",").filter(Boolean), project, secrets });
  process.stdout.write(out.text);
  process.stderr.write(`${out.services.join(" ")}\n`);
} else if (mode === "root") {
  process.stdout.write(rootCompose(args.map((a) => ({ id: a.slice(0, a.indexOf(":")), installDir: a.slice(a.indexOf(":") + 1) }))));
} else if (mode === "env") {
  process.stdout.write(suiteEnv(null, {}));
} else {
  process.stderr.write("usage: render-model.ts render|root|env ...\n");
  process.exit(2);
}
