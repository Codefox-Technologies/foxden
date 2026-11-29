/**
 * A cloud account's credentials: found, asked for, kept, and never in argv.
 *
 * Every value is named by the variable the provider's own tooling reads
 * (`HCLOUD_TOKEN`, `AWS_ACCESS_KEY_ID`, `ARM_SUBSCRIPTION_ID`), so there is one
 * vocabulary for all four places a value can come from, first match winning:
 *
 *   1. the shell's environment: an operator who already uses that cloud has it set;
 *   2. `--credentials-file <path>`: the same names, `KEY=value`, for a script;
 *   3. foxden's own saved file, `~/.config/foxden/cloud/credentials/<provider>.env`
 *      (0600 in a 0700 directory, written only when the person said yes);
 *   4. a masked prompt, on a terminal.
 *
 * Before the prompt comes what this machine is already signed in to (`detect.ts`):
 * a token copied from doctl's or hcloud's own config, a project from gcloud's, an
 * aws profile or `az login` the provider's Terraform reads by itself: whose
 * `ambientCovers` fields are then not asked for at all.
 *
 * The values reach Terraform as its child process's environment (the runner's
 * `env`), which is the one channel no other user on this machine can read. This
 * module never prints a value; refusals name keys only.
 */
import { parseEnvDump } from "../env/dump.ts";
import type { FsPort } from "../ports/fs.ts";
import type { AccountField, CloudProvider, FoundAccount, ProviderId } from "./providers/types.ts";

export type ValueSource = "environment" | "credentials file" | "saved" | "found" | "prompt";

export interface ResolvedAccount {
  /** Field env name → value, for every field found. */
  values: Record<string, string>;
  sources: Record<string, ValueSource>;
  /** The account found on this machine that is in use, when one is. */
  found: FoundAccount | null;
  /** Fields still needed (required, supplied by nothing, not covered by a found account's own sign-in). */
  missing: AccountField[];
  /** Fields whose value is the wrong shape: `KEY: what it should look like`. Never the value. */
  invalid: string[];
}

export function credentialsDir(cloud: string): string {
  return `${cloud}/credentials`;
}

export function credentialsPath(cloud: string, provider: ProviderId): string {
  return `${credentialsDir(cloud)}/${provider}.env`;
}

/** `KEY=value` text → the provider's own fields only; anything else in the file is a problem, named. */
export function readFieldsFile(
  provider: Pick<CloudProvider, "account" | "name">,
  text: string,
  what: string,
): { values: Record<string, string>; problems: string[] } {
  const known = new Set(provider.account.fields.map((f) => f.env));
  // A key file passed for a credentials file: say so once, and never repeat a line of it, its private key would
  // be in the refusal, on the screen and in --json.
  if (/^\s*\{/.test(text)) {
    return { values: {}, problems: [`${what} is JSON (a key file?), not KEY=value lines; it takes ${provider.name}'s own variables (${[...known].join(", ")}), one per line`] };
  }
  const dump = parseEnvDump(text);
  const values: Record<string, string> = {};
  // Line numbers only: whatever stood before the "=" of a malformed line may be a secret.
  const malformed = dump.problems.map((p) => /^line \d+/.exec(p)?.[0] ?? "a line");
  const problems = malformed.length === 0 ? [] : [`${what} ${malformed.slice(0, 3).join(", ")}${malformed.length > 3 ? ` and ${malformed.length - 3} more` : ""}: not KEY=value`];
  for (const v of dump.vars) {
    if (!known.has(v.key)) {
      problems.push(`${what} line ${v.line}: ${v.key} is not one of ${provider.name}'s (${[...known].join(", ")})`);
      continue;
    }
    if (v.value !== "") values[v.key] = v.value;
  }
  return { values, problems };
}

/** The saved file's values; empty when there is none. A file others can read is refused, not used. */
export async function readSaved(
  provider: Pick<CloudProvider, "account" | "name" | "id">,
  fs: FsPort,
  cloud: string,
): Promise<Record<string, string>> {
  const path = credentialsPath(cloud, provider.id);
  if (!(await fs.exists(path))) return {};
  const text = fs.readFilePrivate ? await fs.readFilePrivate(path) : await fs.readFile(path);
  // A saved file foxden wrote holds only known keys; anything else is ignored rather than fatal.
  return readFieldsFile(provider, text, path).values;
}

/** Keep `values` (the provider's fields only) for next time: 0600, in a 0700 directory. */
export async function saveCredentials(
  provider: Pick<CloudProvider, "account" | "id" | "name">,
  fs: FsPort,
  cloud: string,
  values: Record<string, string>,
): Promise<string> {
  const lines = [
    `# ${provider.name}: saved by \`foxden cloud\`. Readable only by you; delete this file to forget it.`,
  ];
  for (const field of provider.account.fields) {
    const value = values[field.env];
    if (value === undefined || value === "") continue;
    if (/[\r\n]/.test(value)) throw new Error(`${field.env} contains a line break; a value is one line`);
    lines.push(`${field.env}=${value}`);
  }
  await fs.mkdir(cloud, 0o700);
  await fs.mkdir(credentialsDir(cloud), 0o700);
  const path = credentialsPath(cloud, provider.id);
  await fs.writeFileAtomic(path, `${lines.join("\n")}\n`, 0o600);
  return path;
}

/** The pure merge: environment, then the credentials file, then the saved file, then the account found on
 * this machine. Prompting is the caller's. */
export function resolveAccount(
  provider: Pick<CloudProvider, "account">,
  sources: {
    env: Record<string, string | undefined>;
    file?: Record<string, string>;
    saved?: Record<string, string>;
    found: FoundAccount | null;
  },
): ResolvedAccount {
  const values: Record<string, string> = {};
  const from: Record<string, ValueSource> = {};
  for (const field of provider.account.fields) {
    const envValue = sources.env[field.env];
    if (envValue !== undefined && envValue !== "") {
      values[field.env] = envValue;
      from[field.env] = "environment";
    } else if (sources.file?.[field.env]) {
      values[field.env] = sources.file[field.env]!;
      from[field.env] = "credentials file";
    } else if (sources.saved?.[field.env]) {
      values[field.env] = sources.saved[field.env]!;
      from[field.env] = "saved";
    } else if (sources.found?.values[field.env]) {
      values[field.env] = sources.found.values[field.env]!;
      from[field.env] = "found";
    }
  }
  return finish(provider, values, from, sources.found);
}

/** Add a value a person typed, and re-judge. */
export function withPrompted(provider: Pick<CloudProvider, "account">, account: ResolvedAccount, env: string, value: string): ResolvedAccount {
  return finish(provider, { ...account.values, [env]: value }, { ...account.sources, [env]: "prompt" }, account.found);
}

function finish(
  provider: Pick<CloudProvider, "account">,
  values: Record<string, string>,
  sources: Record<string, ValueSource>,
  found: FoundAccount | null,
): ResolvedAccount {
  const missing: AccountField[] = [];
  const invalid: string[] = [];
  for (const field of provider.account.fields) {
    const value = values[field.env];
    if (value === undefined) {
      if (!field.optional && !(field.ambientCovers && found?.ambient === true)) missing.push(field);
      continue;
    }
    if (field.shape && !field.shape.test(value)) invalid.push(`${field.env}: ${field.shapeHint ?? `not a valid ${field.label}`}`);
    else if (field.shellOnly?.shape.test(value) && sources[field.env] !== "environment") invalid.push(`${field.env}: ${field.shellOnly.hint}`);
  }
  return { values, sources, found, missing, invalid };
}

/** Did this resolution use anything worth offering to save: a value typed at the prompt? */
export function promptedSecrets(provider: Pick<CloudProvider, "account">, account: ResolvedAccount): boolean {
  return provider.account.fields.some((f) => account.sources[f.env] === "prompt");
}
