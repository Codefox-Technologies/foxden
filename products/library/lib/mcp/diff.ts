import { diffComm } from "@/lib/doc/diff";

/** §15.4: a diff reads at most 2 MB of text; beyond it, read both versions instead. */
export const MAX_DIFF_BYTES = 2 * 1024 * 1024;

export interface LineDiff {
  /** Unified-diff hunks (`@@ -a,n +b,m @@`, then ` `, `-` and `+` lines), three lines of context. */
  diff: string;
  added: number;
  removed: number;
}

type Op = { op: " " | "-" | "+"; line: string; a: number; b: number };

/**
 * What changed between two markdown texts, line by line, as `diff -u` would print it without file
 * headers. Null when they differ in too many places to diff in bounded time (lib/doc/diff.ts): read
 * both instead, as for a text over the cap.
 */
export function lineDiff(before: string, after: string, context = 3): LineDiff | null {
  const chunks = diffComm(before.split("\n"), after.split("\n"));
  if (!chunks) return null;
  const ops: Op[] = [];
  let a = 1;
  let b = 1;
  const push = (op: Op["op"], line: string) => {
    ops.push({ op, line, a, b });
    if (op !== "+") a++;
    if (op !== "-") b++;
  };
  for (const chunk of chunks) {
    if ("common" in chunk) for (const line of chunk.common) push(" ", line);
    else {
      for (const line of chunk.buffer1) push("-", line);
      for (const line of chunk.buffer2) push("+", line);
    }
  }

  const out: string[] = [];
  let k = 0;
  while (k < ops.length) {
    if (ops[k]!.op === " ") {
      k++;
      continue;
    }
    // A hunk runs from `context` lines before its first change to `context` after its last, and two
    // changes closer than twice the context share one.
    const start = Math.max(0, k - context);
    let last = k;
    let j = k;
    while (j < ops.length) {
      if (ops[j]!.op !== " ") {
        last = j++;
        continue;
      }
      let run = j;
      while (run < ops.length && ops[run]!.op === " ") run++;
      if (run === ops.length || run - j > 2 * context) break;
      j = run;
    }
    const stop = Math.min(ops.length, last + context + 1);
    const hunk = ops.slice(start, stop);
    const aLen = hunk.filter((o) => o.op !== "+").length;
    const bLen = hunk.filter((o) => o.op !== "-").length;
    const first = hunk[0]!;
    out.push(`@@ -${aLen ? first.a : first.a - 1},${aLen} +${bLen ? first.b : first.b - 1},${bLen} @@`);
    for (const o of hunk) out.push(`${o.op}${o.line}`);
    k = stop;
  }
  return { diff: out.join("\n"), added: ops.filter((o) => o.op === "+").length, removed: ops.filter((o) => o.op === "-").length };
}
