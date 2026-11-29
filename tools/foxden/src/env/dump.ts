/**
 * An env DUMP: the text an operator or agent has in hand, as opposed to the
 * `.env` foxden writes (env/parse.ts, byte-faithful on purpose).
 * `env`/`printenv`, a copied `.env`, and a hand-written block disagree on
 * details this parser settles once, so `init --env-file` and `config import`
 * read the same thing:
 *   - `export KEY=value` is `KEY=value` (a sourced shell file);
 *   - `#` comments and blank lines are skipped;
 *   - a value wrapped in one pair of matching quotes is unwrapped: `"…"` or
 *     `'…'`: and nothing else about it is interpreted (no `\n`, no `$`
 *     expansion: what is written is the value);
 *   - `\r` is dropped (a file touched from Windows);
 *   - a key is `[A-Za-z_][A-Za-z0-9_]*`; anything else on a non-blank line
 *     is a problem, named by line number, never silently skipped;
 *   - the LAST occurrence of a key wins, as it would in a shell.
 * Values are never logged here, and the caller decides what a key means.
 */

export interface DumpVar {
  key: string;
  value: string;
  /** 1-based, for a problem report the operator can act on. */
  line: number;
}

export interface EnvDump {
  /** First-occurrence order; a repeated key keeps its position, takes its
   * last value. */
  vars: DumpVar[];
  /** Lines that are neither blank, a comment, nor `KEY=value`. */
  problems: string[];
}

const KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function parseEnvDump(text: string): EnvDump {
  const byKey = new Map<string, DumpVar>();
  const problems: string[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const n = i + 1;
    let line = lines[i]!;
    if (line.endsWith("\r")) line = line.slice(0, -1);
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const body = trimmed.startsWith("export ") ? trimmed.slice("export ".length).trimStart() : trimmed;
    const eq = body.indexOf("=");
    if (eq === -1) {
      problems.push(`line ${n}: not KEY=value`);
      continue;
    }
    const key = body.slice(0, eq).trimEnd();
    if (!KEY_PATTERN.test(key)) {
      problems.push(`line ${n}: "${key}" is not a variable name`);
      continue;
    }
    const value = unquote(body.slice(eq + 1).trim());
    const existing = byKey.get(key);
    if (existing) existing.value = value;
    else byKey.set(key, { key, value, line: n });
  }
  return { vars: [...byKey.values()], problems };
}

function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' || first === "'") && last === first) return value.slice(1, -1);
  }
  return value;
}
