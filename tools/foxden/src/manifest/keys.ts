/**
 * Pure questions about a manifest's env contract: no filesystem, no box, no
 * command. They live here rather than beside their first caller because both
 * writers of `.env` need the same answer: `init` when it seeds a fresh file,
 * and `config` when an operator blanks a key by hand. Two copies of this
 * judgement is two spellings of "unset".
 */

import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import { RETIRED_ENV_KEYS, renamedTargets, type RetiredFate, type RetiredKey } from "@codefox/shared/env/retired.ts";
import type { EnvRow, Manifest } from "./schema.ts";

/**
 * The keys of this manifest a container may legitimately never see: so a blank
 * one is written commented out rather than as `KEY=` (`commentOutBlankOptional`).
 * Everything else is REQUIRED and keeps whatever it was written with, blank
 * included: a required key vanishing from `.env` is a worse failure than an
 * empty string, and none of these rows can end up blank in a completed run
 * anyway (`generated`, `derived`, `fixed`, `immutable`, and a `prompted` row
 * whose step refuses a blank answer).
 *  - `unmanaged`: the CLI writes none of them; the example ships them blank to
 *    mean "unset", which is exactly what a comment says.
 *  - `kind: optional` (TAG, COMPOSE_FILE), the operator's or `update`'s.
 *  - `kind: prompted` with `optional: true`, a blank answer IS "no".
 */
export function optionalEnvKeys(manifest: Manifest): Set<string> {
  const keys = new Set<string>(manifest.unmanaged);
  for (const row of manifest.env) {
    if (row.kind === "optional") keys.add(row.key);
    else if (row.kind === "prompted" && row.optional === true) keys.add(row.key);
    else if (row.kind === "derived" && row.initialOnly) keys.add(row.key);
  }
  return keys;
}

/**
 * A `derived from: adminEmail` row `init` seeds ONCE and then leaves alone: an
 * allow-list the operator widened, and HOME_ORG_ID, which cannot move under
 * existing data because init was re-run with another address. Every other
 * adminEmail row is a single address that follows the answer, so a re-run with
 * a corrected address still moves ARCTIC_ACME_EMAIL, SEED_OWNER_EMAIL (but not
 * Library's, below) and EMAIL_FROM. An initialOnly bootstrap address (Admin's
 * BOOTSTRAP_ADMIN_EMAIL, Library's SEED_OWNER_EMAIL) is seeded only on fresh
 * installation, including when the operator later removes it; a re-run never
 * moves it, so a typo there is corrected with `foxden settings set`.
 * One predicate for both writers: `init` skips these on a re-run and `config`
 * only says "re-run foxden install" about the rows a re-run actually moves.
 */
export function seededOnce(row: EnvRow): boolean {
  if (row.kind !== "derived" || row.from !== "adminEmail") return false;
  return row.shape === "email-domain" || row.shape === "csv-emails" || row.shape === "org-id";
}

/**
 * The env key holding this product's public origin: its `derived` row built from
 * the wizard's domain answer: the product's own host, as `https://<domain>`
 * (APP_ORIGIN, BASE_URL, APP_URL). `foxden assistant` builds each server's URL on it
 * and doctor the Resend callback URL, so the two cannot name different hosts.
 * Null when the manifest has no such row.
 */
export function publicOriginKey(manifest: Manifest): string | null {
  const row = manifest.env.find((r) => r.kind === "derived" && r.from === "domain" && r.shape === "https-url");
  return row ? row.key : null;
}

/**
 * The keys this product no longer needs, from the suite's one ledger
 * (`@codefox/shared/env/retired.ts`): the table each product's boot warning
 * reads too, so doctor, `config` and the product itself name the same lines.
 * Manifest ids are registry ids; a manifest with no suite app has no rows.
 */
export function retiredKeysOf(manifest: Manifest, ledger: readonly RetiredKey[] = RETIRED_ENV_KEYS): Map<string, RetiredKey> {
  const rows = new Map<string, RetiredKey>();
  const app = SUITE_APPS.find((a) => a.id === manifest.id)?.id;
  if (app === undefined) return rows;
  for (const row of ledger) if (row.products.includes(app)) rows.set(row.key, row);
  return rows;
}

/** A fate as a `--json` field: a rename carries its new name beside it, and any further names it also fills. */
export function retiredJson(fate: RetiredFate): { fate: string; renamedTo?: string; alsoTo?: string[] } {
  if (typeof fate === "string") return { fate };
  return { fate: "renamed", renamedTo: fate.renamedTo, ...(fate.alsoTo?.length ? { alsoTo: [...fate.alsoTo] } : {}) };
}

/** A fate as the operator reads it. */
export function retiredWords(fate: RetiredFate): string {
  switch (fate) {
    case "dead":
      return "read by nothing";
    case "hardcoded":
      return "now a constant in the app";
    case "inferred":
      return "now worked out from other keys";
    case "derived":
      return "now computed from CODEFOX_APEX or another secret";
    case "moved-db":
      return "now a setting in the app's database";
    default:
      return `renamed to ${renamedTargets(fate).join(" and ")}`;
  }
}
