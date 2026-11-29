/** The suite's one answer to "does this name hold a secret?" and "does this string look like one?".
 * `config.ts` (masking) and `support-bundle.ts` (value substitution) kept separate suffix-anchored lists; they
 * disagreed and both missed `BACKUP_RCLONE_REMOTE`, `CLOUDTALK_API_KEY_ID` and a hand-added `DATABASE_URL` (audit 05 §6).
 * So the rule is a SUBSTRING match, not a suffix one. More keys mask than before, deliberately: a masked non-secret is
 * a `--reveal` away, an unmasked secret is on a screen. Keys that merely POINT AT a credential file are exempt: see
 * `PATH_NOT_SECRET`. */

/** Name fragments that say "this holds a credential". Substring, case insensitive. Explicit alternatives rather than a
 * bare `KEY|PASS`, so a `MONKEY_PATCH` or a `BYPASS_CACHE` does not mask itself. */
const SECRET_NAME_PATTERNS: RegExp[] = [
  /SECRET/i,
  /TOKEN/i,
  /PASSWORD|PASSWD|PASSPHRASE/i,
  // PASS as a whole word: SMTP_PASS, DB_PASS, but not BYPASS/COMPASS.
  /(^|_)PASS(_|$)/i,
  /CREDENTIAL/i,
  // A personal access token, spelled out as its own word.
  /(^|_)PAT(_|$)/i,
  /SALT/i,
  // A trailing SEED only (`RANDOM_SEED`): `SEED_OWNER_NAME` is bootstrap cosmetics.
  /(^|_)SEED$/i,
  // KEY as a whole underscore-token: _KEY, KEY_ID, API_KEY, APIKEY, GOOGLE_SA_KEY_BASE64, but not MONKEY_PATCH.
  /(^|_)(API)?KEYS?(_|$)/i,
  /(^|_)DSN(_|$)/i,
  /HASH/i,
  /SIGNATURE|SIGNING/i,
  // Connection strings carrying user:password inline. NOT a bare `_URL`: PUBLIC_BASE_URL and friends are exactly the
  // configuration a support reader needs to see.
  /(DATABASE|DB|REDIS|AMQP|MONGO|BROKER|SMTP)_URL/i,
  // rclone remotes: `foxden backup`'s destination may be an inline connection string with an access key in it.
  /RCLONE_REMOTE/i,
];

/** Keys that NAME A PATH rather than hold a credential. Under the `*_FILE`/`*_PATH` convention the secret's bytes never
 * enter `.env`, so masking the filename buys nothing and costs two things: `config get` would need `--reveal` for a
 * path the CLI already prints unmasked in its own refusals, and the redactor substitutes BY VALUE, so a short generic
 * path would blank every occurrence of `/etc/foxden/recall.pass` in a bundle (audit 16 §HIGH-7). */
const PATH_NOT_SECRET = /(_FILE|_PATH|_DIR)$/i;

/** True when the key's NAME says it holds a credential. */
export function looksSecretName(key: string): boolean {
  if (PATH_NOT_SECRET.test(key)) return false;
  return SECRET_NAME_PATTERNS.some((re) => re.test(key));
}

/** Shapes that are secrets wherever they appear: the only net for a token reaching a container log from somewhere
 * other than this box's `.env`, which value substitution cannot see.
 * Deliberately narrow, and it must stay that way: a greedy pattern eating long hex would redact image digests and
 * commit shas. Every pattern is anchored on a vendor prefix, structural separator or literal header word, so none can
 * match `sha256:<64 hex>` or a 40-hex sha; tests/unit/audit-redaction.test.ts holds that line. */
export const SECRET_SHAPES: Array<{ re: RegExp; label: string }> = [
  // GitHub classic (ghp_/gho_/ghu_/ghs_/ghr_) and fine-grained (github_pat_).
  { re: /gh[pousr]_[A-Za-z0-9]{16,}/g, label: "github-token" },
  { re: /github_pat_[A-Za-z0-9_]{20,}/g, label: "github-token" },
  { re: /glpat-[A-Za-z0-9_-]{16,}/g, label: "gitlab-token" },
  { re: /xox[baprse]-[A-Za-z0-9-]{10,}/g, label: "slack-token" },
  // AWS access key ids: AKIA (long-lived) and ASIA (STS). The 40-char secret key has no prefix and is not matchable without eating digests.
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, label: "aws-access-key-id" },
  { re: /\bre_[A-Za-z0-9_-]{16,}/g, label: "resend-key" },
  { re: /sk-[A-Za-z0-9-_]{20,}/g, label: "api-key" },
  { re: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, label: "jwt" },
  { re: /\$2[aby]\$[0-9]{2}\$[./A-Za-z0-9]{53}/g, label: "bcrypt-hash" },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, label: "private-key" },
];

/** Shapes whose replacement keeps part of the match: header name, scheme and host, because blanking the whole line
 * would destroy the diagnostic ("which endpoint refused me?") along with the credential. */
const KEEPING_SHAPES: Array<{ re: RegExp; replace: (m: RegExpMatchArray) => string }> = [
  {
    // `authorization: bearer <opaque>` in a container log: usually somebody's live session, not in this box's .env.
    re: /(authorization"?\s*[:=]\s*"?\s*bearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi,
    replace: (m) => `${m[1]}«redacted:bearer»`,
  },
  {
    // user:password@host in any URL (HTTPS_PROXY=… is the audited case). Scheme, host and port stay.
    re: /([a-z][a-z0-9+.-]*:\/\/)([^\s/@:"]+):([^\s/@"]+)@/gi,
    replace: (m) => `${m[1]}${m[2]}:«redacted:url-password»@`,
  },
];

/** Applies every shape above to `text`. Value substitution is the caller's. */
export function redactShapes(text: string): string {
  let out = text;
  for (const { re, label } of SECRET_SHAPES) out = out.replace(re, `«redacted:${label}»`);
  for (const { re, replace } of KEEPING_SHAPES) {
    out = out.replace(re, (...args) => replace(args as unknown as RegExpMatchArray));
  }
  return out;
}
