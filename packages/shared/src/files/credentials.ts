/**
 * Does this text carry a live credential? (Fennec's client documents.)
 *
 * A document a client sends us can hold a private key, an API
 * token or a password line (an audit's appendix, a pasted `.env`, a brief
 * with a staging login, a spreadsheet of logins). A product that stores such
 * a document marks it confidential on arrival, says why, and keeps the text
 * with each value replaced by a marker (`redactCredentials`), so nobody quotes
 * it back to a client and nobody has to remember to check. A hit names only
 * "what kind, on which line", never the secret, so it can be stored, logged
 * and shown. It is best effort: a credential in a shape it does not know, or
 * in an image, is not found.
 *
 * The vendor shapes follow `tools/foxden/src/secret-names.ts`'s
 * `SECRET_SHAPES` (the suite CLI's support-bundle redactor), which is narrow
 * on purpose: every shape is anchored on a vendor prefix, a structural
 * separator or a literal header word, so a commit hash or an image digest is
 * never a hit. For documents it adds the shapes people write by hand: a
 * `password:` or `api_key=` assignment, a two-column table or a sentence
 * ("the password is ..."), a login written as "user / password", a CSV or
 * Markdown table column headed password or secret, and a connection string
 * with a password inline. All of them refuse placeholders ("password:
 * changeme", "postgres://user:password@host", "${DB_PASSWORD}") and prose
 * ("reset your password: click the link"), because a document wrongly marked
 * confidential is a document nobody can send.
 *
 * Linear time, whatever the text (the risk review: an unbounded
 * URL scheme made `"a.".repeat(4e4)` take a second): no pattern has a
 * quantifier that can re-scan what an earlier one consumed, and a line longer
 * than `WINDOW` is read in overlapping windows of that size.
 */

export interface CredentialHit {
  /** What it looks like: "private-key", "github-token", "password-assignment"... */
  kind: string;
  /** 1-based line of the text it is on. */
  line: number;
}

/** What replaces a value in redacted text. */
export const REDACTED = "[credential removed]";

/** The longest stretch of one line a pattern is run over at once, and how far windows overlap. */
const WINDOW = 4096;
const OVERLAP = 256;

/** A token after a vendor prefix that is a real key rather than a placeholder: letters and digits, not one repeated character. */
function looksRandom(token: string): boolean {
  return /[0-9]/.test(token) && /[A-Za-z]/.test(token) && new Set(token).size >= 8;
}

const PLACEHOLDER = /^(?:x+|\*+|\.+|-+|#+|changeme|change_me|password|passwd|secret|example|sample|redacted|hidden|none|null|undefined|todo|tbd|n\/a|your[_-]?\w*|<[^>]*>|\[[^\]]*\]|\{\{.*\}\}|\$\{.*\}|\$[A-Z_][A-Z0-9_]*|%[A-Z_]+%)$/i;
const ENV_REFERENCE = /^(?:process\.env|os\.environ|os\.getenv|getenv|env\(|ENV\[|\$\{|\$\(|\$[A-Za-z_])/;

function classes(value: string): number {
  return [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(value)).length;
}

/** A value named as a key or token that reads as a real secret: no placeholder or reference, and mixed or long. */
function plausibleSecret(value: string): boolean {
  if (value.length < 8 || PLACEHOLDER.test(value) || ENV_REFERENCE.test(value)) return false;
  return classes(value) >= 2 || value.length >= 16;
}

/** A value named as a password: people choose shorter ones than machines, so six mixed characters count. */
function plausiblePassword(value: string): boolean {
  if (value.length < 6 || PLACEHOLDER.test(value) || ENV_REFERENCE.test(value) || /^\(/.test(value)) return false;
  return classes(value) >= 2 || value.length >= 12;
}

/**
 * After the short labels "pass" and "pw": "pass" is a test's verdict, a ticket and a decision in a sentence before
 * it is a password, so a plain word after it ("Passed", "Regression") is not taken; a real one has a digit or a symbol.
 */
function plausibleAfterShortLabel(value: string): boolean {
  return plausiblePassword(value) && /[^A-Za-z]/.test(value);
}

/** The words a password goes by, in a few languages. */
const PASSWORD_WORD = "(?:password|passwd|passwort|kennwort|wachtwoord|contrase(?:n|\u00f1)a|senha|passcode|passphrase|pwd)";

interface Shape {
  kind: string;
  re: RegExp;
  /** Which capture group holds the value; 0 is the whole match. */
  group?: number;
  accept?: (value: string) => boolean;
}

/** Each runs over one line (or one window of it) with the `d` flag, so the value's offsets are known. */
const SHAPES: Shape[] = [
  // PEM, OpenSSH and PGP private keys, by the header line; `redactCredentials` takes the body too.
  { kind: "private-key", re: /-----BEGIN (?:[A-Z0-9]{1,20} ){0,4}PRIVATE KEY(?: BLOCK)?-----/dg },
  { kind: "aws-access-key-id", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/dg },
  { kind: "aws-secret-key", re: /\b(?:aws[_ -]?)?secret[_ -]?access[_ -]?key["']?[ \t]*[:=]?[ \t]*["']?([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+])/dgi, group: 1, accept: (t) => classes(t) >= 3 },
  // GitHub classic (ghp_, gho_, ghu_, ghs_, ghr_) and fine-grained tokens.
  { kind: "github-token", re: /\bgh[pousr]_([A-Za-z0-9]{20,255})\b/dg, group: 0, accept: (t) => looksRandom(t.slice(4)) },
  { kind: "github-token", re: /\bgithub_pat_([A-Za-z0-9_]{22,255})\b/dg, group: 0, accept: (t) => looksRandom(t.slice(11)) },
  { kind: "gitlab-token", re: /\bglpat-([A-Za-z0-9_-]{20,255})\b/dg, group: 0, accept: (t) => looksRandom(t.slice(6)) },
  { kind: "slack-token", re: /\bxox[baprse]-[A-Za-z0-9-]{10,255}/dg, accept: (t) => looksRandom(t.slice(5)) },
  { kind: "slack-webhook", re: /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]{1,20}\/B[A-Z0-9]{1,20}\/[A-Za-z0-9]{16,64}/dg },
  // Stripe secret and restricted keys, live or test; a publishable pk_ key is public by design.
  { kind: "stripe-key", re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,255}\b/dg, accept: (t) => looksRandom(t.slice(8)) },
  { kind: "anthropic-key", re: /\bsk-ant-[A-Za-z0-9_-]{20,255}/dg, accept: (t) => looksRandom(t.slice(7)) },
  { kind: "openai-key", re: /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,255}/dg, accept: (t) => looksRandom(t.replace(/^sk-(?:proj-|svcacct-|admin-)?/, "")) },
  { kind: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/dg },
  { kind: "sendgrid-key", re: /\bSG\.[A-Za-z0-9_-]{16,128}\.[A-Za-z0-9_-]{16,128}/dg },
  { kind: "npm-token", re: /\bnpm_[A-Za-z0-9]{36}\b/dg, accept: (t) => looksRandom(t.slice(4)) },
  { kind: "resend-key", re: /\bre_[A-Za-z0-9_]{20,128}\b/dg, accept: (t) => looksRandom(t.slice(3)) && /[A-Z]/.test(t) },
  { kind: "shopify-token", re: /\bshp(?:at|ss|ca|pa)_[a-fA-F0-9]{32}\b/dg },
  { kind: "huggingface-token", re: /\bhf_[A-Za-z0-9]{30,64}\b/dg, accept: (t) => looksRandom(t.slice(3)) },
  { kind: "digitalocean-token", re: /\bdo[por]_v1_[a-f0-9]{64}\b/dg },
  // A JWT: header and payload are both base64url JSON objects, so both start eyJ.
  { kind: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,4096}\.eyJ[A-Za-z0-9_-]{10,4096}\.[A-Za-z0-9_-]{10,4096}/dg },
  { kind: "bearer-token", re: /\bauthorization"?[ \t]{0,8}[:=][ \t]{0,8}"?[ \t]{0,8}bearer[ \t]{1,8}([A-Za-z0-9._~+/=-]{20,4096})/dgi, group: 1, accept: looksRandom },
  // user:password@host in any URL; the scheme is bounded, which is what keeps this linear.
  { kind: "url-password", re: /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/@:"']{1,256}:([^\s/@"']{1,256})@[^\s/]/dgi, group: 1, accept: plausibleSecret },
  // `password: …`, `DB_PASSWORD=…`, `"Passwort": "…"`: the name ends in a password word.
  {
    kind: "password-assignment",
    re: new RegExp(`(?:^|[\\s"'{,;(])[A-Za-z0-9_.-]{0,64}?${PASSWORD_WORD}["']?[ \\t]{0,8}[:=][ \\t]{0,8}["']?([^\\s"',;]{1,512})`, "dgi"),
    group: 1,
    accept: plausiblePassword,
  },
  // The short labels, only as a whole word, so "bypass:" is not one.
  { kind: "password-assignment", re: /(?:^|[\s"'{,;(])(?:pass|pw)["']?[ \t]{0,8}[:=][ \t]{0,8}["']?([^\s"',;]{1,512})/dgi, group: 1, accept: plausibleAfterShortLabel },
  // A two-column table or a tab-separated pair: the label, then at least two spaces, a tab or a bar.
  { kind: "password-assignment", re: new RegExp(`^[ \\t|]{0,8}${PASSWORD_WORD}(?: {2,32}|\\t{1,8}| {0,8}\\| {0,8})([^\\s|]{1,512})`, "dgi"), group: 1, accept: plausiblePassword },
  { kind: "password-assignment", re: /^[ \t|]{0,8}(?:pass|pw)(?: {2,32}|\t{1,8}| {0,8}\| {0,8})([^\s|]{1,512})/dgi, group: 1, accept: plausibleAfterShortLabel },
  // "the password is …": the value up to its last letter or digit, so a full stop after it is not taken.
  { kind: "password-assignment", re: new RegExp(`\\b${PASSWORD_WORD}[ \\t]{1,8}(?:is|was|will be)[ \\t]{1,8}["'\`]?([^\\s"'\`]{0,511}[A-Za-z0-9!#$%&*@^~])`, "dgi"), group: 1, accept: plausiblePassword },
  // "login: admin@client.com / Tr0ub4dor&3xq".
  { kind: "password-assignment", re: /\b(?:logins?|credentials?|creds)\b[^:\n]{0,24}:[ \t]{0,8}[^\s/]{1,256}[ \t]{1,8}\/[ \t]{1,8}([^\s]{1,512})/dgi, group: 1, accept: plausiblePassword },
  {
    kind: "secret-assignment",
    re: /(?:^|[\s"'{,;(])[A-Za-z0-9_.-]{0,64}?(?:secret|(?:secret|signing|encryption|api|access|private)[_-]?key|apikey|token)["']?[ \t]{0,8}[:=][ \t]{0,8}["']?([^\s"',;]{1,512})/dgi,
    group: 1,
    accept: plausibleSecret,
  },
];

/** A column header naming a secret, in a CSV, tab-separated or Markdown table. */
const SECRET_HEADER = new RegExp(`^(?:[a-z ]{0,24} )?(?:${PASSWORD_WORD}|pass|secret|api[ _-]?key|secret[ _-]?key|access[ _-]?key|token)$`, "i");
/** A column headed with the short label, whose cells are held to `plausibleAfterShortLabel`. */
const SHORT_HEADER = /^(?:[a-z ]{0,24} )?pass$/i;

/**
 * A cell under a secret column that reads as one. Under the short label, or a header holding a space, never one
 * holding a space: a sentence ending in "we pass" or "send the token" makes such a header, and the clause wrapped
 * under it is the false alarm this stops ("API key" holds a space too, and a key holds none). Under a header that is
 * the secret word alone ("password", "secret") a passphrase with spaces is still one.
 */
function plausibleCell(text: string, column: Column): boolean {
  if (/\s/.test(text) && (column.short || column.worded)) return false;
  return column.short ? plausibleAfterShortLabel(text) : plausiblePassword(text);
}

/** A secret column of a table: where it is, whether it was headed with the short label, and whether its header holds a space. */
interface Column {
  at: number;
  short: boolean;
  worded: boolean;
}

interface Found extends CredentialHit {
  /** Offsets of the value in the whole text: what redaction replaces. */
  start: number;
  end: number;
}

function delimiterOf(line: string): string | null {
  if (line.includes("\t")) return "\t";
  if ((line.match(/\|/g)?.length ?? 0) >= 2) return "|";
  if (line.includes(",")) return ",";
  if (line.includes(";")) return ";";
  return null;
}

/** A row's cells with their offsets in the line, a Markdown row's outer bars dropped. */
function cellsOf(line: string, delimiter: string): Array<{ text: string; start: number; end: number }> {
  const cells: Array<{ text: string; start: number; end: number }> = [];
  let from = 0;
  for (let i = 0; i <= line.length; i++) {
    if (i === line.length || line[i] === delimiter) {
      const raw = line.slice(from, i);
      const lead = raw.length - raw.trimStart().length;
      const text = raw.trim();
      cells.push({ text, start: from + lead, end: from + lead + text.length });
      from = i + 1;
    }
  }
  if (delimiter === "|") {
    if (cells[0]?.text === "") cells.shift();
    if (cells.at(-1)?.text === "") cells.pop();
  }
  return cells;
}

/** Every value found, with its offsets, in line order; several per line and kind are kept for redaction. */
function scan(text: string): Found[] {
  const found: Found[] = [];
  const lineBreak = /\r\n|\r|\n/g;
  let lineStart = 0;
  let index = 0;
  // A table whose header named a secret column: its delimiter and the columns.
  let table: { delimiter: string; columns: Column[] } | null = null;
  const lines: Array<{ start: number; end: number }> = [];
  for (const m of text.matchAll(lineBreak)) {
    lines.push({ start: lineStart, end: m.index });
    lineStart = m.index + m[0].length;
  }
  lines.push({ start: lineStart, end: text.length });

  for (const { start, end } of lines) {
    index += 1;
    const line = text.slice(start, end);
    for (let from = 0; from < Math.max(line.length, 1); from += WINDOW - OVERLAP) {
      const window = line.slice(from, from + WINDOW);
      for (const shape of SHAPES) {
        shape.re.lastIndex = 0;
        for (const match of window.matchAll(shape.re)) {
          const group = shape.group ?? 0;
          const value = match[group] ?? "";
          if (shape.accept && !shape.accept(value)) continue;
          const at = match.indices?.[group];
          if (!at) continue;
          found.push({ kind: shape.kind, line: index, start: start + from + at[0], end: start + from + at[1] });
        }
      }
      if (from + WINDOW >= line.length) break;
    }

    // Tables: a header naming a secret column, then every row under it until a line without its delimiter.
    const delimiter = delimiterOf(line);
    if (table && delimiter === table.delimiter) {
      const cells = cellsOf(line, table.delimiter);
      if (!cells.every((c) => /^:?-{2,}:?$/.test(c.text) || c.text === "")) {
        for (const column of table.columns) {
          const cell = cells[column.at];
          if (cell && plausibleCell(cell.text, column)) {
            found.push({ kind: "password-column", line: index, start: start + cell.start, end: start + cell.end });
          }
        }
      }
      continue;
    }
    table = null;
    if (delimiter && line.length <= WINDOW) {
      const columns: Column[] = cellsOf(line, delimiter).flatMap((c, at) =>
        SECRET_HEADER.test(c.text) ? [{ at, short: SHORT_HEADER.test(c.text), worded: /\s/.test(c.text) }] : [],
      );
      if (columns.length > 0) table = { delimiter, columns };
    }
  }
  return found;
}

/** Each kind once per line, in line order. */
function hitsOf(found: readonly Found[]): CredentialHit[] {
  const seen = new Set<string>();
  const hits: CredentialHit[] = [];
  for (const f of [...found].sort((a, b) => a.line - b.line)) {
    const key = `${f.kind}:${f.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({ kind: f.kind, line: f.line });
  }
  return hits;
}

/** Every credential-shaped thing in `text`, by kind and line, once per kind per line, in line order. */
export function findCredentials(text: string): CredentialHit[] {
  return hitsOf(scan(text));
}

/**
 * `text` with every value found replaced by `REDACTED`, and what was found.
 * A private key keeps its BEGIN and END lines and loses everything between
 * them (or, with no END line, the rest of its paragraph). Text with nothing
 * found comes back exactly as given. Best effort, like the scan.
 */
export function redactCredentials(text: string): { text: string; hits: CredentialHit[] } {
  const found = scan(text);
  if (found.length === 0) return { text, hits: [] };
  const ranges: Array<[number, number]> = [];
  for (const f of found) {
    if (f.kind !== "private-key") {
      ranges.push([f.start, f.end]);
      continue;
    }
    // The body: from after the header line to the END fence, else to a blank line or the end.
    const bodyStart = text.indexOf("\n", f.end);
    if (bodyStart < 0) continue;
    const fence = /-----END [A-Z0-9 ]{0,100}-----/g;
    fence.lastIndex = bodyStart;
    const close = fence.exec(text);
    const blank = text.indexOf("\n\n", bodyStart + 1);
    const stop = close && (blank < 0 || close.index < blank) ? close.index - 1 : blank < 0 ? text.length : blank;
    if (stop > bodyStart + 1) ranges.push([bodyStart + 1, stop]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  let out = "";
  let at = 0;
  for (const [start, end] of ranges) {
    if (end <= at) continue;
    out += text.slice(at, Math.max(start, at)) + REDACTED;
    at = end;
  }
  out += text.slice(at);
  return { text: out, hits: hitsOf(found) };
}

/** "private-key (line 3); github-token (lines 9, 12)": what a product records as the reason, never the values. */
export function describeCredentials(hits: readonly CredentialHit[]): string {
  const byKind = new Map<string, number[]>();
  for (const { kind, line } of hits) byKind.set(kind, [...(byKind.get(kind) ?? []), line]);
  return [...byKind]
    .map(([kind, at]) => `${kind} (${at.length === 1 ? "line" : "lines"} ${at.join(", ")})`)
    .join("; ");
}
