/**
 * Loads and validates a product manifest. Manifests are embedded at compile
 * time via a Bun text import, so the released binary needs no filesystem
 * access to its own repo (decision C3 over C2).
 * Add a product with one MANIFESTS entry and one `.yaml` under
 * ../../manifests/: nothing else here changes.
 */

import { parse } from "yaml";
import { z } from "zod/v3";
import boxYaml from "../../manifests/_box.yaml" with { type: "text" };
import sharedYaml from "../../manifests/_shared.yaml" with { type: "text" };
import capeYaml from "../../manifests/cape.yaml" with { type: "text" };
import communicationsYaml from "../../manifests/communications.yaml" with { type: "text" };
import corsacYaml from "../../manifests/corsac.yaml" with { type: "text" };
import fennecYaml from "../../manifests/fennec.yaml" with { type: "text" };
import growthYaml from "../../manifests/growth.yaml" with { type: "text" };
import sechuraYaml from "../../manifests/sechura.yaml" with { type: "text" };
import libraryYaml from "../../manifests/library.yaml" with { type: "text" };
import managementYaml from "../../manifests/management.yaml" with { type: "text" };
import pampasYaml from "../../manifests/pampas.yaml" with { type: "text" };
import pulseYaml from "../../manifests/pulse.yaml" with { type: "text" };
import recallYaml from "../../manifests/recall.yaml" with { type: "text" };
import { plainNameOf } from "../app-names.ts";
import { deepFreeze } from "./freeze.ts";
import { manifestSchema, resourcesSchema, type Manifest } from "./schema.ts";

/** What every box carries once, whatever runs on it (`manifests/_box.yaml`, whose header says what is in it). */
export const BOX_SHARED: Readonly<z.infer<typeof resourcesSchema>> = Object.freeze(
  z.object({ shared: resourcesSchema }).strict().parse(parse(boxYaml as string)).shared,
);

const MANIFESTS: Record<string, string> = {
  recall: recallYaml as string,
  fennec: fennecYaml as string,
  management: managementYaml as string,
  pampas: pampasYaml as string,
  corsac: corsacYaml as string,
  communications: communicationsYaml as string,
  cape: capeYaml as string,
  library: libraryYaml as string,
  pulse: pulseYaml as string,
  growth: growthYaml as string,
  sechura: sechuraYaml as string,
};

/**
 * Products Codefox's own build carries before they launch, and the public copy does not: their manifest is left out
 * of it, and so is every line of this CLI that names one, each ending in `// until launch: <id>` (the export that
 * makes the public copy drops them, so a public build has no manifest, stack file, catalog row or word for it). Tests
 * that read such a product skip where its manifest is absent. Its launch takes the marks off and the id out of this
 * list.
 */
export const UNTIL_LAUNCH: readonly string[] = [];

/**
 * The env rows several products declare identically, keyed by set name:
 * `manifests/_shared.yaml`, whose header carries the rules. A manifest names a
 * set where the rows belong (`- shared: tag-pin`) and `spliceShared` puts them
 * there before validation, so nothing downstream: `config`, `list --json`, the
 * `.env.prod.example` drift test: can tell a spliced row from a written one.
 */
const SHARED_ENV: Record<string, unknown[]> = parse(sharedYaml as string);

/** Replaces each `shared:` marker in an env list with that set's rows, in
 * place, since the list's order is the order `.env` is written in. Anything
 * that is not a marker passes through untouched; zod validates the result, so a
 * malformed shared row fails exactly as a malformed written one does. */
export function spliceShared(id: string, env: unknown): unknown {
  if (!Array.isArray(env)) return env;
  return env.flatMap((row: unknown) => {
    const name = (row as { shared?: unknown } | null)?.shared;
    if (typeof name !== "string") return [row];
    const rows = SHARED_ENV[name];
    if (rows === undefined) {
      const known = Object.keys(SHARED_ENV).join(", ");
      throw new Error(
        `foxden: manifests/${id}.yaml names no shared env set "${name}". Known: ${known}.`,
      );
    }
    return rows;
  });
}

/** Every product id the catalog carries: the table the tests iterate. */
export const MANIFEST_IDS: readonly string[] = Object.keys(MANIFESTS);

/**
 * Compiled in for the operate commands (`update`, `status`, `backup`, `restore`,
 * `logs`, `doctor`, …) but never offered or accepted by `foxden install`: the
 * manifests that say `operateOnly: true` (schema.ts says when). Read off the
 * raw text rather than through `loadManifest`, so importing this module still
 * parses nothing; manifest.test.ts holds it to the parsed field.
 */
export const NOT_INSTALLABLE: readonly string[] = MANIFEST_IDS.filter((id) =>
  /^operateOnly:\s*true\s*(#.*)?$/m.test(MANIFESTS[id] as string),
);

/** The ids `foxden install` offers and accepts: every compiled manifest but NOT_INSTALLABLE's, in manifest order. */
export const INSTALLABLE_IDS: readonly string[] = MANIFEST_IDS.filter((id) => !NOT_INSTALLABLE.includes(id));

/** Every product id this binary carries a manifest for, in manifest order. */
export function manifestIds(): string[] {
  return [...MANIFEST_IDS];
}

/**
 * Parsed manifests, keyed by id. Inlined text can't parse differently twice,
 * but re-running YAML + zod per call cost ~2.5 ms (~6 ms per `catalog()`).
 * Only successes are cached: a bad manifest throws the same error every time.
 * Cached values are deep-frozen; see `freeze.ts` for why freezing, not cloning.
 */
const CACHE = new Map<string, Manifest>();

export function loadManifest(id: string): Manifest {
  const cached = CACHE.get(id);
  if (cached !== undefined) return cached;

  const raw = MANIFESTS[id];
  if (raw === undefined) {
    const known = Object.keys(MANIFESTS).join(", ") || "(none)";
    throw new Error(`foxden: no manifest for app "${id}". Known: ${known}.`);
  }

  let parsed: unknown;
  try {
    parsed = parse(raw);
  } catch (err) {
    throw new Error(
      `foxden: manifests/${id}.yaml is not valid YAML: ${(err as Error).message}`,
    );
  }

  if (parsed !== null && typeof parsed === "object") {
    const doc = parsed as { env?: unknown };
    doc.env = spliceShared(id, doc.env);
  }

  const result = manifestSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    throw new Error(`foxden: manifests/${id}.yaml is invalid:\n${issues}`);
  }

  const title = plainNameOf(id, result.data.name);
  const manifest = deepFreeze({ ...result.data, title, word: title.toLowerCase() });
  CACHE.set(id, manifest);
  return manifest;
}
