/**
 * The registry pull pair, found rather than asked (onboarding audit F9). It is the one answer every install needs
 * and only Codefox can hand over, so whoever has installed once already holds it somewhere `init` can read:
 *
 * 1. **the box itself**: another product installed there carries it in its `.env` (`pullPair`), and so does a re-run
 *    of the same install. It is the box's own credential, the one its updater already pulls with, so it answers a
 *    script as well as a person;
 * 2. **this machine's `docker login`**: `~/.docker/config.json` (or `$DOCKER_CONFIG`) keeps an `auths` entry for
 *    the registry host as base64 `user:token`. On a terminal only: off one, it would answer a script's missing
 *    value with whoever ran it. A `credsStore` helper is never run; an entry it holds is simply not found.
 *
 * A flag, variable, env file or foxden.yaml still wins (`resolveAnswers` reads those first), and nothing here is
 * read when one of them already answers both steps, so an install that brings its own pair costs no extra round trip.
 */

import { pullPair } from "../../adapters/ghcr.ts";
import { readEnvValues } from "../../env/parse.ts";
import { readInstallRecord } from "../../install-record.ts";
import { loadManifest, MANIFEST_IDS } from "../../manifest/load.ts";
import type { Manifest } from "../../manifest/schema.ts";
import type { FsPort } from "../../ports/fs.ts";
import type { Capabilities, Env } from "../../term/capabilities.ts";
import { locateInstall } from "../resolve-product.ts";
import { STEPS, withDefault, type InitStep } from "./steps.ts";

export interface FoundPullPair {
  username: string;
  token: string;
  /** Where it was found, in the operator's words: "the box's Corsac install", "~/.docker/config.json". */
  from: string;
}

const STEP_IDS = ["registryUsername", "registryToken"] as const;

/** Both registry steps already answered by a flag, variable or env file (folded into `env`): nothing to find. */
function alreadyGiven(args: readonly string[], env: Env): boolean {
  return STEP_IDS.every((id) => {
    const s = STEPS.find((x) => x.id === id)!;
    return args.some((a) => a === s.flag || a.startsWith(`${s.flag}=`)) || (env[s.envVar] ?? "") !== "";
  });
}

/** The pair an installed product on `boxFs` already pulls Codefox's registry with, first in manifest order. */
async function fromBox(boxFs: FsPort): Promise<FoundPullPair | null> {
  const record = await readInstallRecord(boxFs).catch(() => ({}));
  const dirs = await Promise.all(MANIFEST_IDS.map((id) => locateInstall(id, boxFs, record).catch(() => null)));
  const pairs = await Promise.all(
    MANIFEST_IDS.map(async (id, i) => {
      const dir = dirs[i];
      if (dir === null || dir === undefined) return null;
      const manifest = loadManifest(id);
      const env = readEnvValues(await boxFs.readFile(`${dir}/.env`).catch(() => ""));
      const pair = pullPair(manifest, env);
      // A mirror's credential is no use against Codefox's own registry.
      if (pair.registry !== manifest.images.default || !pair.user || !pair.token) return null;
      return { username: pair.user, token: pair.token, from: `the box's ${manifest.name} install` };
    }),
  );
  return pairs.find((p) => p !== null) ?? null;
}

/** The `docker login` this machine holds for one of `hosts`, read from its config file. */
async function fromDockerConfig(localFs: FsPort, env: Env, hosts: readonly string[]): Promise<FoundPullPair | null> {
  const dir = env.DOCKER_CONFIG || (env.HOME ? `${env.HOME}/.docker` : "");
  if (dir === "") return null;
  const path = `${dir}/config.json`;
  let auths: Record<string, { auth?: unknown }>;
  try {
    auths = (JSON.parse(await localFs.readFile(path)) as { auths?: Record<string, { auth?: unknown }> }).auths ?? {};
  } catch {
    return null;
  }
  for (const [key, entry] of Object.entries(auths)) {
    const host = key.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!hosts.includes(host) || typeof entry?.auth !== "string") continue;
    const decoded = Buffer.from(entry.auth, "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    if (colon <= 0 || colon === decoded.length - 1) continue;
    const shown = env.HOME && path.startsWith(`${env.HOME}/`) ? `~${path.slice(env.HOME.length)}` : path;
    return { username: decoded.slice(0, colon), token: decoded.slice(colon + 1), from: shown };
  }
  return null;
}

/** The pull pair this selection's registry already has, on the box or (on a terminal) this machine; null if none. */
export async function findPullPair(input: {
  manifests: readonly Manifest[];
  boxFs: FsPort;
  localFs: FsPort;
  env: Env;
  args: readonly string[];
  caps: Capabilities;
}): Promise<FoundPullPair | null> {
  if (alreadyGiven(input.args, input.env)) return null;
  const onBox = await fromBox(input.boxFs).catch(() => null);
  if (onBox !== null || !input.caps.interactive) return onBox;
  const hosts = [...new Set(input.manifests.map((m) => m.images.default.split("/")[0]!))];
  return fromDockerConfig(input.localFs, input.env, hosts).catch(() => null);
}

/** The registry steps answered by what was found: taken without asking (and said in the "kept" line), never shown
 * as a question. A flag or variable still wins, since `resolveAnswers` reads those before any default. */
export function prefillPullPair(steps: InitStep[], found: FoundPullPair | null): InitStep[] {
  if (found === null) return steps;
  return steps.map((s) => {
    if (s.id === "registryUsername") return { ...withDefault(s, found.username), quiet: true, plainName: `registry login from ${found.from}` };
    if (s.id === "registryToken") return { ...withDefault(s, found.token), quiet: true, plainName: "its pull token" };
    return s;
  });
}
