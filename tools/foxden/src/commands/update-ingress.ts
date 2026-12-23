/**
 * What `foxden update` brings the box's front door: the catch-all site a product's manifest gained since `init` wrote
 * the shared Caddyfile (`ingress.onDemand`, such as pages on a company's own subdomains). The same file `init` and
 * `domain set` write with it, made from the box's own file with only the ask and the site added, checked by Caddy
 * before it replaces anything, then handed to the running Caddy (`caddy reload`: the other products' sites keep their
 * connections; a restart would drop every one of them for a moment). Only once Caddy has taken it does the product get
 * the ask's secret in its `.env` (`keyEnv`), which is what turns the feature on there: a front door that refused the
 * change leaves the product saying it cannot take addresses yet. Nothing else in either file changes.
 */
import type { Manifest } from "../manifest/schema.ts";
import { readEnvValues } from "../env/parse.ts";
import { seedEnv } from "../env/seed.ts";
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";
import { composeBaseArgv } from "../stack/compose.ts";
import { CADDY_IMAGE } from "../stack/images.ts";
import { hasCatchAll, ON_DEMAND_KEY, withCatchAll } from "./init/ingress.ts";
import { hex32, INGRESS_DIR } from "./init/plan.ts";

/** `none`: this product asks for no catch-all, or the box has no shared Caddyfile. */
export type CatchAllState = "none" | "present" | "missing";

export async function catchAllState(fs: FsPort, manifest: Manifest): Promise<CatchAllState> {
  if (manifest.ingress.mode !== "shared" || manifest.ingress.onDemand === undefined) return "none";
  const file = `${INGRESS_DIR}/Caddyfile`;
  if (!(await fs.exists(file))) return "none";
  return hasCatchAll(await fs.readFile(file)) ? "present" : "missing";
}

/** The running Caddy, given a Caddyfile on stdin: what `caddy reload` reads with `--config -`. */
export const caddyReloadArgv = (): string[] => [...composeBaseArgv(INGRESS_DIR, ["docker-compose.yml"]), "exec", "-T", "caddy", "caddy", "reload", "--config", "-", "--adapter", "caddyfile"];

/**
 * Add it, when missing: the ask's secret is the one the product's `.env` holds, or a new one. Refused by Caddy (the
 * check, or the reload), the Caddyfile is left as it was, the product's `.env` is not touched, and the reason is
 * thrown. True once Caddy sends unknown hosts to the product and the product holds the secret.
 */
export async function addCatchAll(fs: FsPort, runner: CommandRunner, manifest: Manifest, envPath: string): Promise<boolean> {
  if ((await catchAllState(fs, manifest)) !== "missing" || manifest.ingress.mode !== "shared" || !manifest.ingress.onDemand) return false;
  const { ask, keyEnv } = manifest.ingress.onDemand;
  const held = (readEnvValues(await fs.readFile(envPath)).get(keyEnv) ?? "").trim();
  const key = ON_DEMAND_KEY.test(held) ? held : hex32();
  const file = `${INGRESS_DIR}/Caddyfile`;
  const before = await fs.readFile(file);
  const after = withCatchAll(before, { upstreamPort: manifest.ingress.upstreamPort, onDemand: { ask, key } });
  const run = async (argv: string[], what: string, stdin?: string) => {
    const res = await runner.run(argv, { ...(stdin === undefined ? {} : { stdin }), timeoutMs: 60_000 });
    if (res.code !== 0) throw new Error(what);
  };
  await run(["docker", "run", "--rm", "--network", "none", "-i", CADDY_IMAGE, "caddy", "validate", "--config", "-", "--adapter", "caddyfile"], "Caddy refused the front door with the catch-all added; it was left as it was", after);
  await fs.writeFileAtomic(file, after, 0o600);
  try {
    // The running Caddy reads the new file from stdin: the bind-mounted path inside it still names the file it started
    // with, which an atomic write replaced.
    await run(caddyReloadArgv(), "Caddy did not take the new front door, so it was put back as it was", after);
  } catch (error) {
    await fs.writeFileAtomic(file, before, 0o600);
    throw error;
  }
  if (key !== held) await seedEnv(fs, envPath, [{ key: keyEnv, value: key }]);
  return true;
}
