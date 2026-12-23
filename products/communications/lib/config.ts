import {
  accessFeedShape,
  appSecretShape,
  bugIntakeDestination,
  bugIntakeShape,
  culpeoFennecShape,
  culpeoSechuraShape,
  firstOwnerShape,
  growthCulpeoShape,
  pairedPeer,
  stripBlanks,
  withSuiteOrigins,
} from "@codefox/shared/env";
import { codefoxConfigFromEnv } from "@codefox/shared/auth/codefox-client.ts";
import { z } from "zod/v3";

/** What an instance is called until its operator names it: fine in a sentence, not a name to sign in with. */
export const UNNAMED_ORG = "Your team";

const schema = z.object({
  ...appSecretShape,
  DATABASE_URL: z.string().url(),
  BASE_URL: z.string().url(),
  ORG_NAME: z.string().trim().min(1).default(UNNAMED_ORG),
  // Where pasted-image attachments land: a write-once local object store, the
  // same pattern Corsac and Pampas use.
  STORAGE_DIR: z.string().default("./data"),
  // Slack's credentials, seeded at install by `foxden init` (spec §12 item 7). Optional and secret: with them set
  // the worker connects the Slack app at boot, once, and a later change in Settings is not overridden (the
  // fingerprint in lib/slack/secrets.ts says how). Unset (the ordinary case), Slack is connected on the Channels page.
  SLACK_BOT_TOKEN: z.string().trim().min(1).optional(),
  SLACK_SIGNING_SECRET: z.string().trim().min(1).optional(),
  // Socket Mode's app-level token, for a box Slack cannot reach. Independently optional: an HTTPS install has no
  // use for one, and seeding it stores the credential without choosing the transport.
  SLACK_APP_TOKEN: z.string().trim().min(1).optional(),
  // The commit this image was built from, stamped in at build time (Dockerfile
  // `GIT_SHA` build-arg). Never set in `.env`: it describes the image, not the
  // deployment, and /api/healthz reports it so an operator can see which build
  // is actually serving.
  GIT_SHA: z.string().trim().min(1).optional(),
  // The suite bug-report button. Unset secret → the rail draws no button and
  // the relay 503s; Pulse's origin comes from PULSE_ORIGIN or CODEFOX_APEX.
  ...bugIntakeShape,
  // Admin's origin and the per-app secret it mints as FEED_SECRET_COMMUNICATIONS
  // (the assistance gateway and the mirror read them too); the secret also
  // authenticates the sign-in link report.
  ...accessFeedShape,
  // Fennec (FNC-550): who a visitor is there, by the email they gave, and "Add
  // as a lead". The pair secret, shared with Fennec, turns it on; Fennec's
  // origin is FENNEC_ORIGIN, else the apex's. Declared here so zod keeps what
  // withSuiteOrigins fills in. Unset secret: nothing is asked or drawn.
  ...culpeoFennecShape,
  FENNEC_ORIGIN: z.string().url().optional(),
  // Growth's outreach (B6): approved WhatsApp templates sent from this number for a sequence, and what came back told
  // to Growth. The pair secret, shared with Growth, turns it on; Growth's origin is GROWTH_ORIGIN. Unset: the door
  // answers nothing and nothing is told.
  ...growthCulpeoShape,
  GROWTH_ORIGIN: z.string().url().optional(),
  // Sechura: a conversation becomes an item on a board there, and says when it is finished. The pair secret, shared
  // with Sechura, turns it on; Sechura's origin is SECHURA_ORIGIN. Unset: nothing is asked or drawn.
  ...culpeoSechuraShape,
  SECHURA_ORIGIN: z.string().url().optional(),
  // "Sign in with Codefox": Admin's origin as the assertion issuer. Unset, the
  // button is not drawn and both routes answer as not configured. Distinct from
  // CODEFOX_AUTH_ORIGIN, which is entitlements, not login.
  CODEFOX_AUTH_ISSUER: z.string().url().optional(),
  // Who manages this instance's staff roles. "culpeo" (the default, and what a
  // blank line means): Settings › Staff promotes and demotes, as it always has.
  // "admin": Codefox Admin owns the role — the word its sign-in assertion
  // carries for this app becomes `users.role`, and Culpeo's own role doors
  // refuse and say so (`centralRoleRefusal` in lib/auth/service.ts). With the
  // access feed paired, the worker also folds Admin's live grants onto active
  // accounts every five minutes (`syncStaffRolesFromAdmin`, the suite's
  // `foldPeopleFromAdmin`).
  //
  // Named after Fennec's PEOPLE_MANAGED_BY rather than carrying this product's
  // COMMUNICATIONS_ prefix: it is the same suite decision, and an operator who
  // has set it once should recognise it here. "staff" is this product's word
  // for the people Fennec calls "people".
  //
  // A connected product has no People controls of its own (product owner),
  // so "admin" also stops accounts being added here: a person
  // arrives at their first sign-in with Codefox. Granting an inbox stays
  // local in both modes, because inbox grants have no central vocabulary.
  //
  // Enabling and disabling follow, but only where Admin's own switch reaches
  // this box: the access feed paired and ACCESS_ENFORCEMENT=enforce
  // (`centralStatusGovernance` in lib/access/feed.ts). Short of that, taking
  // a grant away in Admin ends nothing here, so Disable stays: an operator can
  // always remove a leaver from somewhere, which is why this mode cannot
  // leave an instance unmanageable.
  STAFF_MANAGED_BY: z.enum(["admin", "culpeo"]).default("culpeo"),
  // The address whose first sign-in with Codefox makes this install's first manager while Culpeo manages its own
  // people (the suite's first-owner rule, `seedOwnerEmail` below). `foxden init` seeds the installer's email.
  ...firstOwnerShape,
  // The setup link's token for the password first boot, running alone (`app/api/auth/setup`); read raw there.
  COMMUNICATIONS_SETUP_TOKEN: z.string().optional(),
}).superRefine((value, ctx) => {
  // The assertion is the ONLY thing that carries a role into this product. With
  // no issuer, "admin" would freeze every role where it stands with no door
  // left to change it in either place — so it refuses the boot rather than
  // arriving as a silently unadministrable instance.
  if (value.STAFF_MANAGED_BY === "admin" && !value.CODEFOX_AUTH_ISSUER) {
    ctx.addIssue({
      code: "custom",
      path: ["STAFF_MANAGED_BY"],
      message: "STAFF_MANAGED_BY=admin needs CODEFOX_AUTH_ISSUER: the sign-in assertion is the only thing that carries a role here. Set it, or leave STAFF_MANAGED_BY blank for Culpeo's own Settings › Staff.",
    });
  }
});

export type Config = z.infer<typeof schema>;

let cached: Config | undefined;

export function config(): Config {
  return (cached ??= schema.parse(withSuiteOrigins(stripBlanks(process.env))));
}

/** Where this instance files bug reports, or null when it is not wired to Pulse. */
export function bugReportDestination(c: Config = config()): { origin: string; secret: string } | null {
  return bugIntakeDestination(c as unknown as Record<string, string | undefined>);
}

/** Growth's origin and the pair secret, or null when this instance is not linked to Growth's outreach. */
export function growthPeer(c: Config = config()): { origin: string; secret: string } | null {
  return pairedPeer("growth", "GROWTH_CULPEO_SECRET", c as unknown as Record<string, string | undefined>);
}

/** Sechura's origin and the pair secret, or null when this instance is not linked to Sechura. */
export function sechuraPeer(c: Config = config()): { origin: string; secret: string } | null {
  return pairedPeer("sechura", "CULPEO_SECHURA_SECRET", c as unknown as Record<string, string | undefined>);
}

/** Fennec's origin and the pair secret, or null when this instance is not paired with Fennec. */
export function fennecPeer(c: Config = config()): { origin: string; secret: string } | null {
  return pairedPeer("fennec", "CULPEO_FENNEC_SECRET", c as unknown as Record<string, string | undefined>);
}

/**
 * Codefox Admin as the authority over staff roles, or null while Culpeo manages its own
 * (`STAFF_MANAGED_BY`). The URL is what every refusal names, so an operator who is told
 * "not here" is told where.
 *
 * **The raw environment is read before `config()`, and that is load-bearing.** This is reached
 * from `setUserRole` and `provisionUser` (`lib/auth/service.ts`), both of which long predate
 * this switch, and `config()` parses the whole environment eagerly and throws on one that is not
 * fully declared. Parsing here would therefore make every caller of those two functions — and
 * every test that touches one, including suites that have nothing to do with governance —
 * declare `APP_SECRET`, `DATABASE_URL` and `BASE_URL` to use a feature nobody turned on. It is
 * sound rather than a shortcut: an absent or blank value IS the schema's default (`culpeo`), so
 * there is provably nothing to look up, and `stripBlanks` means the schema would read a blank
 * line the same way. The moment the key holds anything the full parse runs, so a misspelt value
 * still refuses rather than quietly reading as "off".
 *
 * The issuer check after that is redundant given the schema's refine, and is kept to keep the
 * type honest — the same note Fennec's `peopleChangeRefusal` makes about its own.
 */
export function centralStaffGovernance(c?: Config): { adminUrl: string } | null {
  if (!c && !process.env.STAFF_MANAGED_BY) return null;
  const parsed = c ?? config();
  if (parsed.STAFF_MANAGED_BY !== "admin" || !parsed.CODEFOX_AUTH_ISSUER) return null;
  return { adminUrl: parsed.CODEFOX_AUTH_ISSUER.replace(/\/+$/, "") };
}

/**
 * `SEED_OWNER_EMAIL`, normalised, or undefined when unset or not an address. Read raw, as `centralStaffGovernance`
 * is and for the same reason: the sign-in path that asks must not need the whole environment parsed.
 */
export function seedOwnerEmail(env: Record<string, string | undefined> = process.env): string | undefined {
  return firstOwnerShape.SEED_OWNER_EMAIL.parse(env.SEED_OWNER_EMAIL);
}

/** Central sign-in through Codefox Admin, or null when this instance is not connected to it.
 *  The derivation is `codefoxConfigFromEnv` (`@codefox/shared/auth/codefox-client`), the suite's one copy. */
export function codefoxAuthConfig(c: Config = config()): { issuer: string; clientId: string; redirectUri: string } | null {
  return codefoxConfigFromEnv("communications", c);
}
