/**
 * The cloud accounts this machine is already signed in to.
 *
 * Each provider's `account.detect` reads its own cloud's CLI files: doctl's
 * `config.yaml`, `~/.aws`, gcloud's configurations, `~/.oci/config`: and the
 * shell, so a person who already uses that cloud is asked for nothing. This
 * module is what they read through (`DetectProbe`: files and variables only:
 * never the network, never a CLI run), the INI parser four of them share, the
 * generic presence check for a provider with no `detect` of its own, and the
 * last word on what a found account may carry: only the provider's own
 * fields, only values that pass their shape, one line each, and names a
 * terminal can print.
 */
import { homeDir } from "../auth/credentials.ts";
import type { FsPort } from "../ports/fs.ts";
import { stripEscapes } from "../term/untrusted.ts";
import type { CloudProvider, DetectProbe, FoundAccount } from "./providers/types.ts";

/** Bigger than any CLI's config; a file past it is not one, and is not read into memory twice over. */
const MAX_BYTES = 1 << 20;

/** Go's `os.UserConfigDir()`: `%AppData%` on Windows, `~/Library/Application Support` on a Mac, else
 * `$XDG_CONFIG_HOME` (when absolute) or `~/.config`. */
export function userConfigDir(env: Readonly<Record<string, string | undefined>>, platform: string): string | null {
  const home = homeDir(env);
  if (platform === "win32") return env.APPDATA ? env.APPDATA.replace(/\\/g, "/") : null;
  if (platform === "darwin") return home === null ? null : `${home}/Library/Application Support`;
  const xdg = env.XDG_CONFIG_HOME ?? "";
  if (xdg !== "") return xdg.startsWith("/") ? xdg : null;
  return home === null ? null : `${home}/.config`;
}

export function probeFor(fs: FsPort, env: Readonly<Record<string, string | undefined>>, platform: string): DetectProbe {
  const home = homeDir(env);
  return {
    home,
    env,
    platform,
    configDir: userConfigDir(env, platform),
    async read(path) {
      try {
        if (!(await fs.exists(path))) return null;
        const text = await fs.readFile(path);
        return text.length > MAX_BYTES ? null : text.replace(/^\uFEFF/, "");
      } catch {
        return null;
      }
    },
    async exists(path) {
      try {
        return await fs.exists(path);
      } catch {
        return false;
      }
    },
    async list(dir) {
      try {
        // A directory that is not there throws, which is the same answer as an empty one.
        return fs.listDir ? await fs.listDir(dir) : [];
      } catch {
        return [];
      }
    },
    show(path) {
      return home !== null && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
    },
  };
}

/**
 * INI as the clouds' CLIs write it (Python's configparser, the AWS and OCI SDKs, gcloud): `[section]`
 * headers: whatever follows the closing bracket ignored, as configparser and go-ini do, so `[work] ; staging`
 * is section `work`: `key = value`, `key=value` or `key: value` (split at the first of the two, as
 * configparser does), `#`/`;` comment lines. An indented line continues the previous
 * value (AWS's nested `s3 =` settings) and is skipped. Keys before any header go under `""`. A section
 * named twice is merged, the later value winning.
 */
export function parseIni(text: string): Map<string, Record<string, string>> {
  const sections = new Map<string, Record<string, string>>();
  let current: Record<string, string> = {};
  sections.set("", current);
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s/.test(raw)) continue;
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    const header = /^\[(.+)\]/.exec(line);
    if (header) {
      const name = header[1]!.trim();
      current = sections.get(name) ?? {};
      sections.set(name, current);
      continue;
    }
    const separators = [line.indexOf("="), line.indexOf(":")].filter((i) => i > 0);
    if (separators.length === 0) continue;
    const eq = Math.min(...separators);
    current[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return sections;
}

/** Without a `detect`: any of the provider's `ambient` files or variables present is one account, as before. */
async function presence(provider: Pick<CloudProvider, "account">, probe: DetectProbe): Promise<FoundAccount[]> {
  for (const ambient of provider.account.ambient) {
    const byEnv = (ambient.env ?? []).some((name) => (probe.env[name] ?? "") !== "");
    let byFile = false;
    if (!byEnv && probe.home !== null) {
      for (const rel of ambient.files ?? []) {
        if (await probe.exists(`${probe.home}/${rel}`)) {
          byFile = true;
          break;
        }
      }
    }
    if (byEnv || byFile) return [{ name: "signed-in", label: ambient.label, active: true, ambient: true, values: {} }];
  }
  return [];
}

const ONE_LINE = /^[^\r\n\0]+$/;

/** A name, label or path from someone's config file, as one plain line: escapes (colour ones too) and control
 * characters gone, runs of space folded: so it can sit in a menu, a --json document, or after --account. */
function plain(text: string): string {
  return stripEscapes(text)
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
const VARIABLE = /^[A-Z][A-Z0-9_]*$/;

/**
 * What `detect` found, made safe to use and to print: names and labels a terminal cannot be steered by,
 * each name once, values only for the provider's own fields and only in their shape (a value that is not
 * is an account left out, not a refusal for something the person never typed), the region only when the
 * provider lists it, and at most one active account, first.
 */
/** A session's argv carries a profile name read from the operator's files: one line each, and nothing after the
 * program's own words that the CLI could read as a flag of its own (a profile named `--endpoint-url=…`). */
const SESSION_FLAGS = new Set(["--profile", "--output"]);
function safeArgv(argv: readonly string[]): boolean {
  return argv.length > 1 && argv.every((part) => ONE_LINE.test(part) && (SESSION_FLAGS.has(part) || !part.startsWith("-")));
}

export function cleanAccounts(provider: Pick<CloudProvider, "account" | "regions">, found: readonly FoundAccount[]): FoundAccount[] {
  const fields = new Map(provider.account.fields.map((f) => [f.env, f]));
  const seen = new Set<string>();
  const out: FoundAccount[] = [];
  for (const a of found) {
    const name = plain(a.name);
    const label = plain(a.label);
    const where = a.where === undefined ? "" : plain(a.where);
    if (name === "" || label === "" || seen.has(name)) continue;
    const values: Record<string, string> = {};
    let usable = true;
    for (const [key, value] of Object.entries(a.values)) {
      const field = fields.get(key);
      if (field === undefined || !ONE_LINE.test(value) || (field.shape !== undefined && !field.shape.test(value))) {
        usable = false;
        break;
      }
      values[key] = value;
    }
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(a.env ?? {})) {
      if (!VARIABLE.test(key) || fields.has(key) || !ONE_LINE.test(value)) usable = false;
      else env[key] = value;
    }
    if (!usable) continue;
    seen.add(name);
    out.push({
      name,
      label,
      ...(where !== "" ? { where } : {}),
      active: a.active,
      ambient: a.ambient,
      values,
      ...(Object.keys(env).length > 0 ? { env } : {}),
      ...(a.region !== undefined && provider.regions.some((r) => r.id === a.region) ? { region: a.region } : {}),
      ...(a.session !== undefined && safeArgv(a.session.check) && safeArgv(a.session.renew) ? { session: a.session } : {}),
    });
  }
  const first = out.findIndex((a) => a.active);
  for (let i = 0; i < out.length; i++) out[i]!.active = i === first;
  if (first > 0) out.unshift(...out.splice(first, 1));
  return out;
}

/** Every account this machine is signed in to for `provider`, active first. A `detect` that throws finds none:
 * reading someone else's config file is best-effort, and the person can still paste. */
export async function detectAccounts(
  provider: Pick<CloudProvider, "account" | "regions">,
  fs: FsPort,
  env: Readonly<Record<string, string | undefined>>,
  platform: string,
): Promise<FoundAccount[]> {
  const probe = probeFor(fs, env, platform);
  try {
    return cleanAccounts(provider, provider.account.detect ? await provider.account.detect(probe) : await presence(provider, probe));
  } catch {
    return [];
  }
}
