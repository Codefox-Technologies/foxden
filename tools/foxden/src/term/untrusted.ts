/**
 * The ONE filter between a box's bytes and the operator's terminal (audit 17
 * §F5). THE THREAT: server output is attacker-influenced more often than it
 * looks (a log line echoing a request path, a `compose ps` cell, sshd's
 * pre-auth banner), and a terminal executes what it is shown: OSC 52 replaces
 * the clipboard so the next paste into a root shell is someone else's command,
 * OSC 0/2 retitles the window to hide which box this is, CSI rewrites lines so
 * a red FAIL reads green, a lone CR overwrites the line just read.
 * SURVIVES: printable text, newline, tab, SGR (`ESC [ … m`) so a coloured app
 * log still looks right. Dropped: every other C0, all C1, every OSC/DCS/APC/
 * PM/SOS string, every CSI not ending in `m`. `foxden logs --raw` turns it off.
 * WHERE: every remote string reaching the terminal as prose (`note`,
 * `console.log`, `failJson`'s message). A `--json` field is not a terminal:
 *  - an IDENTIFIER or state word the box chose is cleaned AT THE BOUNDARY where
 *    it is parsed, so prose and document agree: no escape there is legitimate;
 *  - PROSE another program wrote is cleaned at the print site only, the field
 *    keeping the bytes: `JSON.stringify` encodes escapes as `\uXXXX`, and
 *    deleting bytes from a diagnostic a script reads serves nobody.
 * A second, inline, "just this once" filter is how the halves drift apart.
 */

/** Stateful because a sequence can straddle chunks: an unfinished escape's tail
 * is held for the next, and an unterminated one is never printed. */
export function escapeFilter(): (chunk: string, end?: boolean) => string {
  let held = "";
  return (chunk, end = false) => {
    const text = held + chunk;
    held = "";
    let out = "";
    let i = 0;
    while (i < text.length) {
      const ch = text[i]!;
      const code = ch.charCodeAt(0);
      if (ch === "\x1b") {
        const next = text[i + 1];
        if (next === undefined) { held = text.slice(i); break; }
        if (next === "[") {
          // CSI: parameter and intermediate bytes, then one final byte.
          let j = i + 2;
          while (j < text.length && text.charCodeAt(j) >= 0x20 && text.charCodeAt(j) <= 0x3f) j++;
          while (j < text.length && text.charCodeAt(j) >= 0x20 && text.charCodeAt(j) <= 0x2f) j++;
          if (j >= text.length) { held = text.slice(i); break; }
          if (text[j] === "m") out += text.slice(i, j + 1);
          i = j + 1;
          continue;
        }
        if (next === "]" || next === "P" || next === "X" || next === "^" || next === "_") {
          // A string sequence, terminated by BEL or ST (ESC \).
          let j = i + 2;
          while (j < text.length && text[j] !== "\x07" && !(text[j] === "\x1b" && text[j + 1] === "\\")) j++;
          if (j >= text.length) { held = text.slice(i); break; }
          i = text[j] === "\x07" ? j + 1 : j + 2;
          continue;
        }
        i += 2; // a two-byte escape: dropped whole
        continue;
      }
      if (ch === "\n" || ch === "\t") out += ch;
      else if (code < 0x20 || code === 0x7f) { /* other C0 and DEL: dropped */ }
      else if (code >= 0x80 && code <= 0x9f) { /* C1: dropped */ }
      else out += ch;
      i++;
    }
    if (end) held = "";
    return out;
  };
}

/** One-shot form, for output already held whole in a string. */
export function stripEscapes(text: string): string {
  return escapeFilter()(text, true);
}
