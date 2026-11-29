/**
 * Fennec in the public playground (`PLAYGROUND_MODE=on`): an install that
 * belongs to exactly ONE visitor.
 *
 * Fennec is one organisation per install and has no per-record owner (a CRM
 * where reps hide deals from each other is a worse CRM), so unlike Corsac's shared playground install there is nothing
 * inside it that could keep two visitors apart. The playground therefore gives
 * each visitor an install of their own (a stack: database, app, worker, mcp),
 * seeded with the neutral demo data, and this mode is what makes that install
 * refuse everyone else even if a router sends them to it:
 *
 *  1. **One person.** `PLAYGROUND_VISITOR_ORG` (the `pg_<cloud user id>` that
 *     Cloud's playground issuer puts in the assertion) and
 *     `PLAYGROUND_VISITOR_EMAIL` name the visitor. Sign-in admits an assertion
 *     only when both match (`admitsVisitor`), and the password door is dark.
 *  2. **Nothing reaches outward.** Every key the env schema reads is refused
 *     unless `PLAYGROUND_ALLOWED_KEYS` lists it. A key added to Fennec later is
 *     refused here until somebody decides it is safe, which a list of
 *     forbidden keys could not promise. Mail goes only to the visitor's own
 *     address (`modules/messaging/transport.ts`); invitations are refused.
 *  3. **AI is off.** AI runs only through Codefox Admin's gateway, and the
 *     feed secret that connects it is refused, so nothing is spent on a stranger.
 *
 * Unset, every function here answers "not the playground" and no other
 * install changes. This file imports nothing from env.ts (env.ts imports it).
 */

/** The shape of the id Cloud's playground issuer mints: `pg_` and a Cloud user id. */
export const PLAYGROUND_ORG_PATTERN = /^pg_[A-Za-z0-9_-]{8,}$/;

/**
 * The only keys of the env schema a playground install may set. Everything
 * else the schema reads (sign-in doors, mail servers, webhooks, integrations,
 * AI, peers, the apex) is refused at boot.
 */
export const PLAYGROUND_ALLOWED_KEYS: readonly string[] = Object.freeze([
  "NODE_ENV",
  "DATABASE_URL",
  "APP_SECRET",
  "APP_ORIGIN",
  // Mail goes only to the visitor's own address (sendMail's guard); SMTP is refused.
  "RESEND_API_KEY",
  // The visitor is the first admin (findOrCreateSsoUser).
  "SEED_OWNER_EMAIL",
  "DISABLED_MODULES",
  "BUSINESS_TIMEZONE",
  "BUSINESS_WEEK",
  "BUSINESS_HOURS",
  "BUSINESS_HOLIDAYS",
  "PHONE_REGION",
  "MCP_ALLOWED_HOSTS",
  // Cloud's playground issuer: the only door.
  "CODEFOX_AUTH_ISSUER",
  "PLAYGROUND_MODE",
  "PLAYGROUND_VISITOR_ORG",
  "PLAYGROUND_VISITOR_EMAIL",
]);

const present = (v: string | undefined): v is string => typeof v === "string" && v.trim() !== "";

/**
 * The boot rules, each naming its variable. `source` is the environment after
 * blanks are stripped; `schemaKeys` is every key the schema reads. Returns
 * `[key, message]` pairs, empty when the mode is off or the setup is sound.
 */
export function playgroundIssues(
  source: Record<string, string | undefined>,
  schemaKeys: readonly string[],
): [string, string][] {
  if (source.PLAYGROUND_MODE === undefined) return [];
  if (source.PLAYGROUND_MODE !== "on") {
    return [["PLAYGROUND_MODE", 'PLAYGROUND_MODE must be "on" or unset']];
  }
  const issues: [string, string][] = [];
  if (!present(source.PLAYGROUND_VISITOR_ORG) || !PLAYGROUND_ORG_PATTERN.test(source.PLAYGROUND_VISITOR_ORG)) {
    issues.push(["PLAYGROUND_VISITOR_ORG", "PLAYGROUND_MODE=on needs PLAYGROUND_VISITOR_ORG, the visitor's pg_<cloud user id> (a playground install belongs to one person)"]);
  }
  if (!present(source.PLAYGROUND_VISITOR_EMAIL) || !source.PLAYGROUND_VISITOR_EMAIL.includes("@")) {
    issues.push(["PLAYGROUND_VISITOR_EMAIL", "PLAYGROUND_MODE=on needs PLAYGROUND_VISITOR_EMAIL, the visitor's address (the only one mail may go to)"]);
  }
  if (!present(source.CODEFOX_AUTH_ISSUER)) {
    issues.push(["CODEFOX_AUTH_ISSUER", "PLAYGROUND_MODE=on needs CODEFOX_AUTH_ISSUER: the playground signs in only with Cloud's playground issuer"]);
  }
  if (
    !present(source.SEED_OWNER_EMAIL) ||
    !present(source.PLAYGROUND_VISITOR_EMAIL) ||
    source.SEED_OWNER_EMAIL.trim().toLowerCase() !== source.PLAYGROUND_VISITOR_EMAIL.trim().toLowerCase()
  ) {
    issues.push(["SEED_OWNER_EMAIL", "PLAYGROUND_MODE=on needs SEED_OWNER_EMAIL equal to PLAYGROUND_VISITOR_EMAIL: the visitor is the install's only manager"]);
  }
  for (const key of schemaKeys) {
    if (PLAYGROUND_ALLOWED_KEYS.includes(key)) continue;
    if (present(source[key])) {
      issues.push([key, `PLAYGROUND_MODE=on refuses ${key}: a playground install sets nothing that reaches beyond the visitor's own data`]);
    }
  }
  return issues;
}

export interface PlaygroundVisitor {
  org: string;
  email: string;
}

const normal = (email: string): string => email.trim().toLowerCase();

/**
 * Whether a sign-in assertion is the one person this install belongs to. Both
 * the workspace id and the address must match, so neither a visitor with the
 * right address on a forged id nor another visitor routed here gets in.
 */
export function admitsVisitor(visitor: PlaygroundVisitor, claims: { orgId?: string | null; email: string }): boolean {
  return !!claims.orgId && claims.orgId === visitor.org && normal(claims.email) === normal(visitor.email);
}

/** Whether `to` (one address or several) is only the visitor's own. An empty list is refused. */
export function mailsOnlyVisitor(visitorEmail: string, to: string | readonly string[]): boolean {
  const list = typeof to === "string" ? [to] : [...to];
  if (list.length === 0) return false;
  // `Name <a@b>` is read by its address; anything that does not parse to exactly the visitor is refused.
  return list.every((entry) => {
    const m = /<([^<>]+)>\s*$/.exec(entry);
    return normal(m ? m[1]! : entry) === normal(visitorEmail);
  });
}

/** The words for something the playground turns off. */
export const offOnPlayground = (what: string): string => `${what} is turned off on the playground.`;
