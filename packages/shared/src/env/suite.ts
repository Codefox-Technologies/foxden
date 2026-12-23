/**
 * Facts more than one product needs live once, in the CLI-owned `/etc/foxden/suite.env`; `CODEFOX_SUITE` says
 * which products belong; secrets between two services derive from `CODEFOX_BOX_KEY`. An explicit legacy secret
 * always wins, so a box wired by hand keeps working. Node-only: keep it out of edge bundles.
 */

import { SUITE_APPS, originFor } from "../apps/registry.ts";
import type { AppId } from "../contracts/events.ts";
import { deriveSubkey } from "./derive.ts";
import { FEED_SUFFIX, linksByScheme } from "./links.ts";

export { FEED_SUFFIX };

/**
 * Everything `/etc/foxden/suite.env` may hold. A value in a product's own `.env` wins. `ANTHROPIC_API_KEY` is for
 * Admin's gateway only.
 * Deliberately absent: the Admin issuer, since switching sign-in is `CODEFOX_SSO`'s decision; and
 * `PEOPLE_MANAGED_BY`, since a product given `admin` without its pairing keys and `ACCESS_ENFORCEMENT=enforce`
 * refuses to boot, and enforcing before reading a shadow log can lock a whole team out.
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
 * The facts that reach a product's `.env`, and what a product that spells one differently calls it. A fact absent
 * from a product's `.env` contract is not written there. The box key, the member list and the SSO list never leave
 * the box file.
 */
export const SUITE_FACT_SPELLINGS: Partial<Record<SuiteFactKey, Partial<Record<AppId, string>>>> = {
  GOOGLE_CLIENT_ID: { recall: "AUTH_GOOGLE_ID" },
  GOOGLE_CLIENT_SECRET: { recall: "AUTH_GOOGLE_SECRET" },
  // Arctic reads the Microsoft client as AUTH_MICROSOFT_*.
  ENTRA_CLIENT_ID: { recall: "AUTH_MICROSOFT_ID" },
  ENTRA_CLIENT_SECRET: { recall: "AUTH_MICROSOFT_SECRET" },
  ALLOWED_EMAIL_DOMAINS: { management: "SIGNIN_ALLOWED_DOMAINS" },
  // Must match each manifest's `email.fromEnv` and `email.resendApiKeyEnv`. Library refuses to boot on the key
  // without its LIBRARY_EMAIL_FROM.
  EMAIL_FROM: {
    library: "LIBRARY_EMAIL_FROM",
    management: "RESEND_FROM_EMAIL",
    recall: "RESEND_FROM_EMAIL",
    pulse: "RESEND_FROM_EMAIL",
    communications: "COMMUNICATIONS_EMAIL_FROM",
  },
  RESEND_API_KEY: { communications: "COMMUNICATIONS_RESEND_API_KEY" },
  // Arctic's updater reads the pull pair under its own name.
  UPDATER_REGISTRY_USERNAME: { recall: "RECALL_REGISTRY_USERNAME" },
  UPDATER_REGISTRY_TOKEN: { recall: "RECALL_REGISTRY_TOKEN" },
};

/**
 * Each suite fact under its canonical name, filled from the product's own spelling when only that is set; the
 * canonical name wins. Nothing is written back to the process.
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
 * Whether this product signs people in through Admin: listed in `CODEFOX_SSO`, or its own `CODEFOX_AUTH_ISSUER`.
 * Never inferred from an apex.
 */
export function ssoEnabled(app: AppId, env: Env): boolean {
  return list(env.CODEFOX_SSO).includes(app) || Boolean(env.CODEFOX_AUTH_ISSUER?.trim());
}

export interface SuiteLinkSpec {
  /** The derivation label; both ends compute `deriveSubkey(CODEFOX_BOX_KEY, purpose)`. */
  purpose: string;
  apps: readonly [AppId, AppId];
  /** The hand-wired key each end reads first. Set, it wins. */
  legacy: Partial<Record<AppId, string>>;
}

/** The `codefox-box-key` rows of `./links.ts`. */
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
 * Null when the link is off. On when this end's legacy secret is set, or when both ends are in `CODEFOX_SUITE` and
 * `CODEFOX_BOX_KEY` is set. An apex, a box key or membership alone never turns a link on.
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

