/**
 * `foxden install --list [app]`: every app this build can install, what it is for and what it needs. The JSON is the
 * catalogue an assistant reads; the page for one app is drawn from its manifest (`product-page.ts`), so it cannot promise
 * what the install would not do.
 */
import { canonicalProductId, disabledProducts, displayWord, listedCatalog, plainName, switchedOffLine, withInstallSwitch } from "../catalog.ts";
import { noSuchApp, wordsAt } from "../app-words.ts";
import { splitTarget } from "../target.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { emitJson, failJson } from "../term/json.ts";
import { asciify, columns, paint } from "../term/render.ts";
import { defaultStreams } from "../term/streams.ts";
import { flagFailure } from "../term/usage.ts";
import { localIsServer } from "./laptop.ts";
import { productFacts, type ProductFacts } from "./product-page.ts";

const NAME = "foxden install --list";

export interface ListDeps {
  write?: (s: string) => void;
  caps?: Capabilities;
  env?: Env;
}

export async function run(args: string[], deps: ListDeps = {}): Promise<number> {
  const env = deps.env ?? {};
  const caps = deps.caps ?? processCapabilities(args, env);
  const badFlag = flagFailure(NAME, args, caps, { boolean: ["--no-pick", "--full"], positionals: 1 });
  if (badFlag !== null) return badFlag;
  const off = disabledProducts(env);
  if ("error" in off) return failJson(caps.json, off.error, { caps, code: 2 });
  const apps = withInstallSwitch(listedCatalog(), off.ids);
  const at = wordsAt(args)[0];
  const id = at === undefined ? undefined : canonicalProductId(args[at]!);
  const one = id === undefined ? undefined : apps.find((e) => e.id === id);
  if (at !== undefined && one === undefined) return failJson(caps.json, `${NAME}: ${noSuchApp(args[at]!)}`, { caps });

  const host = splitTarget(args).host;
  const hasBox = host !== undefined || localIsServer(caps.platform, env);
  const where = host ?? (hasBox ? "this server" : "a Linux server (add one first)");
  if (caps.json) {
    emitJson(
      one !== undefined
        ? { ...entryJson(one), where, facts: productFacts(one, where, hasBox) }
        : { products: apps.map((e) => ({ ...entryJson(e), species: e.brand?.species ?? null, sizing: e.sizing })), summary: { total: apps.length, installable: apps.filter((e) => e.installable).length } },
    );
    return 0;
  }
  const write = deps.write ?? defaultStreams().out;
  if (one !== undefined) {
    const facts = productFacts(one, where, hasBox);
    write(`${asciify(caps, page(caps, one.id, one.summary, one.name, facts).join("\n"))}\n`);
    return 0;
  }
  const rows = apps.map((e) => [
    `  ${paint(caps, plainName(e.id), "heading")}`,
    paint(caps, plainName(e.id) === e.name ? "" : e.name, "dim"),
    e.disabled ? paint(caps, switchedOffLine(e.name), "dim") : e.summary,
  ]);
  write(`${asciify(caps, columns(rows, caps.columns).join("\n"))}\n\n  ${paint(caps, `foxden install ${displayWord(apps[0]!.id)}`, "accent")}   install one, or several: name them one after another\n`);
  return 0;
}

type Entry = ReturnType<typeof listedCatalog>[number];

function entryJson(e: Entry): Record<string, unknown> {
  return {
    id: e.id,
    name: e.name,
    plainName: plainName(e.id),
    word: displayWord(e.id),
    descriptor: e.descriptor,
    family: e.family,
    path: e.path,
    summary: e.summary,
    installable: e.installable,
    disabled: e.disabled === true,
  };
}

function page(caps: Capabilities, id: string, summary: string, own: string, facts: ProductFacts | null): string[] {
  const plain = plainName(id);
  const lines = [`  ${paint(caps, plain, "heading")}${plain === own ? "" : paint(caps, `  ${own}`, "dim")}`, `  ${summary}`];
  if (facts === null) return [...lines, `  ${switchedOffLine(own)}`];
  const size = facts.tiers[0]!;
  return [
    ...lines,
    "",
    `  On its own it needs a server with ${size.vcpu} processors, ${size.ramGb} GB of memory and ${size.diskGb} GB of disk.`,
    "",
    "  Installing it will",
    ...facts.does.map((d, i) => paint(caps, `  ${String(i + 1).padStart(2)}. ${d}`, "dim")),
    "",
    `  ${paint(caps, `foxden install ${displayWord(id)}`, "accent")}`,
  ];
}
