/**
 * `foxden install --answers`: what an install takes, and where every value comes from.
 *
 * The question an agent asks before `foxden install`, answered without a box, a sign-in or a network call: which values
 * foxden makes itself (never supply them), which the agent can decide alone (a safe default, or something readable on
 * the machine), and which only the person can make at a provider, with the page, the steps and what blank does. With
 * `--domain` it also prints the exact redirect addresses to register at Google and Microsoft, and `--template` writes
 * the `install.env` that `foxden install --env-file` reads, required lines first, every optional one commented out.
 *
 * Read from the same sources `init` acts on: the step registry (`init/steps.ts`), the manifests, and the value
 * catalogue (`env/sources.json`), so this page cannot promise what `init` would refuse.
 */
import { canonicalProductId, displayWord, listedCatalog, plainName, productWords } from "../catalog.ts";
import { loadManifest } from "../manifest/load.ts";
import type { Manifest } from "../manifest/schema.ts";
import { aboutKeys } from "../env/about.ts";
import { answerSource, keySource, type ValueSource, type Who } from "../env/sources.ts";
import { refusal } from "./config.ts";
import { stepsForSelection, validateDomain, type InitStep } from "./init/steps.ts";
import { redirectUris } from "./init/handover.ts";
import { productHost } from "./init/plan.ts";
import { sharedManifest } from "../stack/ingress-topology.ts";
import type { Capabilities, Env } from "../term/capabilities.ts";
import { processCapabilities } from "../term/capabilities.ts";
import { emitJson, failJson, type EmitJson } from "../term/json.ts";
import { flagFailure, wantsJson } from "../term/usage.ts";
import { defaultStreams } from "../term/streams.ts";
import { sentenceList } from "../term/format.ts";
import { paint, wrap } from "../term/render.ts";

export interface EnvDeps {
  caps?: Capabilities;
  env?: Env;
  write?: (s: string) => void;
  /** Where the one JSON document goes (a test collects it). */
  emit?: EmitJson;
}

/** One answer `init` takes, with where it comes from. */
export interface AnswerDoc extends ValueSource {
  id: string;
  /** The question as `init` asks it. */
  title: string;
  /** How a script gives it: the variable (also an `install.env` line) and the flag. */
  envVar: string;
  flag: string;
  secret: boolean;
  required: boolean;
}

/** The parsed argv, or a usage error. */
function parse(args: readonly string[]): { products?: string; domain?: string; template: boolean; key?: string } | string {
  const out: { products?: string; domain?: string; template: boolean; key?: string } = { template: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--products") out.products = args[++i];
    else if (a.startsWith("--products=")) out.products = a.slice("--products=".length);
    else if (a === "--domain") out.domain = args[++i];
    else if (a.startsWith("--domain=")) out.domain = a.slice("--domain=".length);
    else if (a === "--template") out.template = true;
    else if (!a.startsWith("-")) out.key = a;
  }
  if (out.products === undefined && args.includes("--products")) return "--products needs a list, such as admin,fennec";
  if (out.domain === undefined && args.includes("--domain")) return "--domain needs a domain, such as example.com";
  return out;
}

/** The manifests for a `--products` list, or the words it could not read. */
export function selection(products: string | undefined): { manifests: Manifest[] } | { unknown: string[] } {
  const words = products === undefined ? listedCatalog().map((e) => e.id) : products.split(",").map((w) => w.trim()).filter(Boolean);
  const unknown: string[] = [];
  const ids: string[] = [];
  for (const word of words) {
    const id = canonicalProductId(word);
    if (id === null || !listedCatalog().some((e) => e.id === id)) unknown.push(word);
    else if (!ids.includes(id)) ids.push(id);
  }
  return unknown.length > 0 ? { unknown } : { manifests: ids.map(loadManifest) };
}

/** Every answer the selection takes, each with its source. */
export function answersFor(manifests: readonly Manifest[]): AnswerDoc[] {
  return stepsForSelection(manifests).map((s: InitStep) => {
    const source = answerSource(s.id) ?? { who: "person" as Who, from: s.title };
    const doc: AnswerDoc = {
      id: s.id,
      title: s.title,
      envVar: s.envVar,
      flag: s.flag,
      secret: s.secret === true,
      required: !s.optional && s.defaultValue === undefined && s.derive === undefined && source.default === undefined,
      ...source,
    };
    if (s.defaultValue !== undefined && doc.default === undefined) doc.default = s.defaultValue;
    return doc;
  });
}

/** The keys foxden writes itself for each product: generated, derived and fixed. Nobody supplies these. */
export function foxdenKeys(manifests: readonly Manifest[]): Record<string, string[]> {
  return Object.fromEntries(manifests.map((m) => [m.id, m.env.filter((r) => keySource(m, r.key)?.who === "foxden").map((r) => r.key)]));
}

/** The addresses to register at each provider, for the selection on `domain`. */
export function redirectsFor(manifests: readonly Manifest[], domain: string): { google: string[]; microsoft: string[] } {
  const withAdmin = manifests.some((m) => m.id === "management");
  const out = { google: [] as string[], microsoft: [] as string[] };
  for (const m of manifests) {
    const shaped = manifests.length > 1 && m.ingress.mode === "self" && m.ingress.coInstall ? sharedManifest(m) : m;
    const uris = redirectUris(m.id, `https://${productHost(shaped, domain)}`, withAdmin);
    out.google.push(...uris.google);
    out.microsoft.push(...uris.microsoft);
  }
  return out;
}

/** One value by its key or answer id, across the selection: an init answer, or a key in a product's `.env`. */
export function lookup(manifests: readonly Manifest[], word: string): Record<string, unknown> | null {
  const answers = answersFor(manifests);
  const answer = answers.find((a) => a.id === word || a.envVar === word);
  const products: Array<Record<string, unknown>> = [];
  for (const m of manifests) {
    const row = m.env.find((r) => r.key === word);
    const source = keySource(m, word);
    if (source === null) continue;
    const viaAnswer = row?.kind === "prompted" && row.answerKey !== undefined ? answers.find((a) => a.id === row.answerKey) : undefined;
    const about = aboutKeys(m).get(word);
    products.push({ product: m.id, kind: row?.kind ?? "unmanaged", ...(about !== undefined ? { about } : {}), ...source, ...(viaAnswer ? { answer: viaAnswer.id, envVar: viaAnswer.envVar } : {}) });
  }
  if (!answer && products.length === 0) return null;
  return { key: word, ...(answer ? { answer } : {}), ...(products.length > 0 ? { products } : {}) };
}

/** One value for a person: what it is for, where it comes from, what leaving it out does, and how to change it. */
function explained(caps: Capabilities, manifests: readonly Manifest[], word: string): string {
  const answer = answersFor(manifests).find((a) => a.id === word || a.envVar === word);
  const apps = manifests.filter((m) => keySource(m, word) !== null);
  const say = (text: string, indent = 0): string[] => wrap(text, Math.max(40, caps.columns - 2), indent);
  const out = ["", apps.length > 0 ? `${paint(caps, word, "heading")}, a setting of ${sentenceList(apps.map((m) => plainName(m.id)))}` : `${paint(caps, word, "heading")}, an answer foxden install takes`];
  // Apps that say the same are said once.
  const purposes = new Map<string, string[]>();
  for (const m of apps) {
    const text = aboutKeys(m).get(word);
    if (text !== undefined) purposes.set(text, [...(purposes.get(text) ?? []), plainName(m.id)]);
  }
  for (const [text, names] of purposes) out.push("", ...say(purposes.size > 1 ? `${sentenceList(names)}: ${text}` : text));
  const source = answer ?? apps.map((m) => keySource(m, word)!).sort((a, b) => Number(b.who === "person") - Number(a.who === "person"))[0]!;
  if (answer !== undefined || source.who !== "agent") out.push("", ...say(source.from), ...(source.url ? [paint(caps, source.url, "url")] : []));
  source.steps?.forEach((step, i) => out.push(...say(`${i + 1}. ${step}`, 3)));
  if (answer !== undefined || source.who === "person") out.push(...(source.blank ? ["", ...say(`Left out: ${source.blank}`)] : []));
  const mine = apps.filter((m) => refusal(m, word) === null);
  if (mine.length > 0) out.push("", `${paint(caps, "Change it with", "dim")}  foxden settings set ${word} value ${displayWord(mine[0]!.id)}`);
  return `${out.join("\n")}\n\n`;
}

/** The `install.env` text: what is needed set (or to fill), every optional answer commented with its source. */
export function template(manifests: readonly Manifest[], domain?: string): string {
  const answers = answersFor(manifests);
  const lines = [
    "# install.env: every answer foxden install takes for these apps. Fill the empty lines, then run:",
    "#   foxden install --non-interactive --env-file install.env",
    "# Secrets may go here (keep the file 0600, and delete it after); foxden makes every other secret itself.",
    "",
    `FOXDEN_PRODUCTS=${manifests.map((m) => m.id).join(",")}`,
  ];
  for (const a of answers) {
    lines.push("", `# ${a.title}`, `# ${who(a.who)}: ${a.from}`);
    if (a.url) lines.push(`# Where: ${a.url}`);
    for (const look of a.lookFirst ?? []) lines.push(`# Look first: ${look}`);
    if (a.blank) lines.push(`# Blank: ${a.blank}`);
    const value = a.id === "domain" && domain ? domain : (a.default ?? "");
    lines.push(a.required ? `${a.envVar}=${value}` : `# ${a.envVar}=${value}`);
  }
  if (domain) {
    const r = redirectsFor(manifests, domain);
    if (r.google.length + r.microsoft.length > 0) {
      lines.push("", "# Redirect addresses to register, if you set up Google or Microsoft sign-in:");
      for (const u of r.google) lines.push(`#   Google:    ${u}`);
      for (const u of r.microsoft) lines.push(`#   Microsoft: ${u}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function who(w: Who): string {
  return w === "foxden" ? "foxden makes it" : w === "agent" ? "Decide alone" : "Only the person can make it";
}

export async function run(args: string[], deps: EnvDeps = {}): Promise<number> {
  const caps = deps.caps ?? processCapabilities(args, deps.env);
  const write = deps.write ?? defaultStreams().out;
  const json = wantsJson(args);
  const emit = deps.emit ?? emitJson;
  const bad = flagFailure("foxden install --answers", args, caps, { boolean: ["--template"], valued: ["--products", "--domain"], positionals: 1 });
  if (bad !== null) return bad;
  const parsed = parse(args);
  if (typeof parsed === "string") return failJson(json, `foxden install --answers: ${parsed}\n  → foxden install --answers --help`, { caps });
  const picked = selection(parsed.products);
  if ("unknown" in picked) {
    return failJson(json, `foxden install --answers: no app called ${picked.unknown.join(", ")}; the names are ${productWords().join(", ")}.\n  → foxden install --list   every app, and what each needs`, { caps });
  }
  const { manifests } = picked;
  if (parsed.domain !== undefined) {
    const problem = validateDomain(parsed.domain);
    if (problem !== null) return failJson(json, `foxden install --answers: ${problem}`, { caps });
  }

  if (parsed.key !== undefined) {
    const found = lookup(manifests, parsed.key);
    if (found === null) {
      return failJson(json, `foxden install --answers: nothing in ${manifests.map((m) => m.title).join(", ")} reads ${parsed.key}.\n  → foxden install ${manifests.map((m) => m.id).join(",")} --answers   every value these take`, { caps });
    }
    if (json) emit({ ok: true, ...found });
    else write(caps.interactive ? explained(caps, manifests, parsed.key) : `${JSON.stringify(found, null, 2)}\n`);
    return 0;
  }

  if (parsed.template) {
    write(template(manifests, parsed.domain));
    return 0;
  }

  const answers = answersFor(manifests);
  const redirects = parsed.domain !== undefined ? redirectsFor(manifests, parsed.domain) : undefined;
  const products = manifests.map((m) => m.id).join(",");
  const next = [
    `foxden install ${products} --template${parsed.domain ? ` --domain ${parsed.domain}` : ""} > install.env`,
    "foxden install --non-interactive --env-file install.env --agent",
  ];
  if (json) {
    emit({
      ok: true,
      products: manifests.map((m) => m.id),
      rule: "Supply only what `required` marks and the person asked for. foxden makes every `foxden` value; an `agent` value has a default or can be read on the machine; a `person` value is optional unless required, and its `blank` says what leaving it out does.",
      answers,
      foxdenMakes: foxdenKeys(manifests),
      ...(redirects ? { redirects } : {}),
      next,
    });
    return 0;
  }
  const groups: Array<[Who, string]> = [
    ["agent", "Decide alone (a default, or something on this machine)"],
    ["person", "Only the person can make (blank is fine unless marked required)"],
    ["foxden", "foxden makes these: never supply them"],
  ];
  write(`${paint(caps, `What foxden install takes for ${manifests.map((m) => m.title).join(", ")}`, "accent")}\n`);
  for (const [w, heading] of groups) {
    const rows = answers.filter((a) => a.who === w);
    if (rows.length === 0) continue;
    write(`\n${paint(caps, heading, "heading")}\n`);
    for (const a of rows) {
      write(`  ${a.envVar}${a.required ? paint(caps, "  required", "warn") : ""}\n    ${a.from}\n`);
      if (a.url) write(`    ${paint(caps, a.url, "url")}\n`);
      if (a.blank && !a.required) write(`    ${paint(caps, `blank: ${a.blank}`, "dim")}\n`);
    }
  }
  const made = Object.values(foxdenKeys(manifests)).reduce((n, keys) => n + keys.length, 0);
  write(`\n${paint(caps, `foxden also writes ${made} settings itself (secrets, addresses, pinned values); \`foxden settings about <KEY>\` explains any one.`, "dim")}\n`);
  if (redirects) {
    write(`\n${paint(caps, "Redirect addresses to register", "accent")}\n`);
    for (const u of redirects.google) write(`  Google     ${u}\n`);
    for (const u of redirects.microsoft) write(`  Microsoft  ${u}\n`);
  }
  write(`\n${next.map((n) => `  → ${n}`).join("\n")}\n`);
  return 0;
}
