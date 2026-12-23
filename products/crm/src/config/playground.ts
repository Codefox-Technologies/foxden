/**
 * The public playground (`PLAYGROUND_MODE=on`): an install that belongs to exactly ONE visitor. Fennec has
 * no per-record owner, so nothing inside one install could keep two visitors apart.
 * 1. One person: sign-in admits an assertion only when the workspace id and the address both match
 * (`admitsVisitor`), and the password door is dark.
 * 2. Nothing reaches outward: every key the env schema reads is refused unless `PLAYGROUND_ALLOWED_KEYS`
 * lists it, so a new key is refused until somebody decides it is safe. Mail goes only to the visitor's own
 * address; invitations are refused.
 * 3. AI is off: the feed secret that connects it is refused.
 * This file imports nothing from env.ts (env.ts imports it).
 */

/** `pg_` and a user id. */
const PLAYGROUND_ORG_PATTERN = /^pg_[A-Za-z0-9_-]{8,}$/;

/** Everything else the schema reads is refused at boot. */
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
  // The playground issuer: the only door.
  "CODEFOX_AUTH_ISSUER",
  "PLAYGROUND_MODE",
  "PLAYGROUND_VISITOR_ORG",
  "PLAYGROUND_VISITOR_EMAIL",
]);

const present = (v: string | undefined): v is string => typeof v === "string" && v.trim() !== "";

/**
 * `source` is the environment after blanks are stripped; `schemaKeys` is every key the schema reads.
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

interface PlaygroundVisitor {
  org: string;
  email: string;
}

const normal = (email: string): string => email.trim().toLowerCase();

/**
 * Both the workspace id and the address must match, so neither the right address on a forged id nor
 * another visitor gets in.
 */
export function admitsVisitor(visitor: PlaygroundVisitor, claims: { orgId?: string | null; email: string }): boolean {
  return !!claims.orgId && claims.orgId === visitor.org && normal(claims.email) === normal(visitor.email);
}

/** An empty list is refused. */
export function mailsOnlyVisitor(visitorEmail: string, to: string | readonly string[]): boolean {
  const list = typeof to === "string" ? [to] : [...to];
  if (list.length === 0) return false;
  // `Name <a@b>` is read by its address; anything that does not parse to exactly the visitor is refused.
  return list.every((entry) => {
    const m = /<([^<>]+)>\s*$/.exec(entry);
    return normal(m ? m[1]! : entry) === normal(visitorEmail);
  });
}

export const offOnPlayground = (what: string): string => `${what} is turned off on the playground.`;
