/**
 * A box is a suite. The facts more than one product needs live once, in the
 * CLI-owned `/etc/foxden/suite.env` every product's compose loads ahead of its
 * own `.env`; which products belong is one explicit line, `CODEFOX_SUITE`; and
 * every secret that exists only so two Codefox services trust each other is
 * derived from one root, `CODEFOX_BOX_KEY`, instead of generated and copied.
 *
 * An explicit legacy secret always wins, so a box wired by hand keeps working
 * until `foxden suite adopt` removes both halves of a pair together.
 *
 * Node-only (it derives with `node:crypto`): keep it out of edge bundles.
 * Pulse's API reaches this package through its symlink but does not read this
 * module yet (issue #1009).
 */

import { SUITE_APPS, originFor } from "../apps/registry.ts";
import type { AppId } from "../contracts/events.ts";
import { deriveSubkey } from "./derive.ts";
import { FEED_SUFFIX, linksByScheme } from "./links.ts";

export { FEED_SUFFIX };

/**
 * Everything `/etc/foxden/suite.env` may hold. Anything else belongs to one product.
 *
 * Widened to the facts that are genuinely one fact on a box: the sign-in
 * clients (Google and Entra) and the sending address. `ANTHROPIC_API_KEY` is Admin's gateway's
 * vendor key (AI goes only through Admin, so no product reads it). Origins are the
 * apex's job; a feed secret is per product and derived, so neither is a fact here. The
 * Admin issuer is deliberately absent: it switches a product's sign-in, which is
 * `CODEFOX_SSO`'s decision and never a default that arrives with a shared file.
 *
 * Widened again (step 5 of the settings plan: a server setting is set once) to two more
 * things that are one fact on a box: the company's name as the products fall back to it (`ORG_NAME`),
 * and the registry pull pair every updater sidecar signs in with. Like every fact, each reaches a
 * product only when the operator runs `foxden suite set`, and a value in a product's own `.env` still
 * wins.
 *
 * Who manages people (`PEOPLE_MANAGED_BY`) is deliberately NOT a fact, though it reads like one: a
 * product given `admin` without its pairing keys and `ACCESS_ENFORCEMENT=enforce` refuses to boot, and
 * enforcing before reading a shadow log once locked a whole team out. It stays a per-product step with
 * its own checks (`peopleFor` in `tools/foxden`, `foxden doctor`'s `people-managed-by`).
 */
export const SUITE_FACT_KEYS = [
  "CODEFOX_APEX",
  "CODEFOX_SUITE",
  "CODEFOX_BOX_KEY",
  "CODEFOX_SSO",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "ENTRA_CLIENT_ID",
  "ENTRA_CLIENT_SECRET",
  "ENTRA_ALLOWED_TENANTS",
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "ANTHROPIC_API_KEY",
  "ALLOWED_EMAIL_DOMAINS",
  "ACCESS_ENFORCEMENT",
  "ORG_NAME",
  "UPDATER_REGISTRY_USERNAME",
  "UPDATER_REGISTRY_TOKEN",
] as const;

export type SuiteFactKey = (typeof SUITE_FACT_KEYS)[number];

/**
 * The facts that reach a product's `.env`, and what a product that spells one differently calls
 * it. A fact absent from a product's own `.env` contract is not written there, so a product that
 * has no Entra sign-in is never handed an Entra client. Three keys never leave the box file: the
 * box key (links derive from it on the box, "no root key is loaded into products"), the member
 * list, and the SSO list (both are read from the suite, not from a product).
 */
export const SUITE_FACT_SPELLINGS: Partial<Record<SuiteFactKey, Partial<Record<AppId, string>>>> = {
  GOOGLE_CLIENT_ID: { recall: "AUTH_GOOGLE_ID" },
  GOOGLE_CLIENT_SECRET: { recall: "AUTH_GOOGLE_SECRET" },
  // Arctic's calendar connect has always read the Microsoft client as AUTH_MICROSOFT_*; the Entra registration
  // is the same one every other product calls ENTRA_CLIENT_*.
  ENTRA_CLIENT_ID: { recall: "AUTH_MICROSOFT_ID" },
  ENTRA_CLIENT_SECRET: { recall: "AUTH_MICROSOFT_SECRET" },
  ALLOWED_EMAIL_DOMAINS: { management: "SIGNIN_ALLOWED_DOMAINS" },
  // Mail's two halves under each product's own name, as its manifest's `email.fromEnv` and `email.resendApiKeyEnv`
  // say (a test in tools/foxden pins the two together). Unmapped, `foxden suite sync` handed Library the key without
  // its LIBRARY_EMAIL_FROM, and Library refuses to boot on half a pair.
  EMAIL_FROM: {
    library: "LIBRARY_EMAIL_FROM",
    management: "RESEND_FROM_EMAIL",
    recall: "RESEND_FROM_EMAIL",
    pulse: "RESEND_FROM_EMAIL",
    communications: "COMMUNICATIONS_EMAIL_FROM",
  },
  RESEND_API_KEY: { communications: "COMMUNICATIONS_RESEND_API_KEY" },
  // Arctic's updater has always read the pull pair under its own name.
  UPDATER_REGISTRY_USERNAME: { recall: "RECALL_REGISTRY_USERNAME" },
  UPDATER_REGISTRY_TOKEN: { recall: "RECALL_REGISTRY_TOKEN" },
};

/**
 * An environment with each suite fact under its canonical name, filled from the product's own spelling when only
 * that is set. A box that set `AUTH_MICROSOFT_ID` and a box given `ENTRA_CLIENT_ID` by `foxden suite set` read
 * the same way; where both are set the canonical name wins. Nothing is written back to the process.
 */
export function canonicalSuiteFacts(app: AppId, env: Record<string, string | undefined>): Record<string, string | undefined> {
  const out = { ...env };
  for (const fact of SUITE_FACT_KEYS) {
    const own = SUITE_FACT_SPELLINGS[fact]?.[app];
    if (own && !out[fact]?.trim() && out[own]?.trim()) out[fact] = out[own];
  }
  return out;
}

/** The suite facts a product's `.env` may be given. */
export const SUITE_PROJECTED_KEYS: readonly SuiteFactKey[] = SUITE_FACT_KEYS.filter(
  (k) => k !== "CODEFOX_BOX_KEY" && k !== "CODEFOX_SUITE" && k !== "CODEFOX_SSO",
);

/** The key `app` reads this fact under. */
export function suiteFactKeyFor(app: AppId, fact: SuiteFactKey): string {
  return SUITE_FACT_SPELLINGS[fact]?.[app] ?? fact;
}

type Env = Record<string, string | undefined>;

function list(value: string | undefined): AppId[] {
  const known = new Set<string>(SUITE_APPS.map((a) => a.id));
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is AppId => known.has(s));
}

/** The products `CODEFOX_SUITE` names. Unknown names are ignored; unset means none — links stay off. */
export function suiteMembers(env: Env): Set<AppId> {
  return new Set(list(env.CODEFOX_SUITE));
}

/**
 * Whether this product signs people in through Admin. `CODEFOX_SSO` lists the
 * products that do; the legacy per-product `CODEFOX_AUTH_ISSUER` still counts.
 * Never inferred from an apex: switching sign-in is a decision, not a default.
 */
export function ssoEnabled(app: AppId, env: Env): boolean {
  return list(env.CODEFOX_SSO).includes(app) || Boolean(env.CODEFOX_AUTH_ISSUER?.trim());
}

export interface SuiteLinkSpec {
  /** The derivation label; both ends compute `deriveSubkey(CODEFOX_BOX_KEY, purpose)`. */
  purpose: string;
  apps: readonly [AppId, AppId];
  /** The hand-wired key each end used to read. Set, it wins. */
  legacy: Partial<Record<AppId, string>>;
}

/**
 * Every link between two Codefox services on a box, and what each end used to call its secret. A view over the one
 * table (`./links.ts`, the `codefox-box-key` rows), so the installer and the products read the same description.
 */
export const SUITE_LINKS: readonly SuiteLinkSpec[] = linksByScheme("codefox-box-key").map((l) => ({
  purpose: l.purpose,
  apps: [l.from, l.to] as const,
  legacy: l.keys as Partial<Record<AppId, string>>,
}));

export interface ResolvedLink {
  peer: AppId;
  /** Null when the peer has no resolvable origin (no apex, no explicit origin). */
  origin: string | null;
  secret: string;
  source: "explicit" | "derived";
}

/**
 * This product's end of a link, or null when the link is off.
 *
 * On when this end's legacy secret is set (hand-wired boxes), or when both ends
 * are in `CODEFOX_SUITE` and `CODEFOX_BOX_KEY` is set. An apex alone, a box key
 * alone, or membership alone never turns a link on.
 */
export function suiteLink(purpose: string, self: AppId, env: Env, peer?: AppId): ResolvedLink | null {
  const spec = SUITE_LINKS.find(
    (l) => l.purpose === purpose && l.apps.includes(self) && (peer === undefined || l.apps.includes(peer)),
  );
  if (!spec) throw new Error(`No suite link "${purpose}" for ${self}${peer ? ` and ${peer}` : ""}`);
  const other = spec.apps[0] === self ? spec.apps[1] : spec.apps[0];
  const origin = originFor(other, env) ?? null;

  const legacyKey = spec.legacy[self];
  const explicit = legacyKey ? env[legacyKey]?.trim() : undefined;
  if (explicit) return { peer: other, origin, secret: explicit, source: "explicit" };

  const boxKey = env.CODEFOX_BOX_KEY?.trim();
  const members = suiteMembers(env);
  if (!boxKey || !members.has(self) || !members.has(other)) return null;
  return { peer: other, origin, secret: deriveSubkey(boxKey, purpose), source: "derived" };
}

/**
 * A secret shared by services inside one product's compose (Arctic's app and
 * bot fleet, Fennec's app and acquisition worker). The legacy key wins; else it
 * derives from `CODEFOX_BOX_KEY`; else undefined and the caller keeps its own
 * refusal.
 */
export function internalSecret(purpose: string, legacyKey: string, env: Env): string | undefined {
  const explicit = env[legacyKey]?.trim();
  if (explicit) return explicit;
  const boxKey = env.CODEFOX_BOX_KEY?.trim();
  return boxKey ? deriveSubkey(boxKey, purpose) : undefined;
}
