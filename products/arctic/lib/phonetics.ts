/**
 * `metaphone` is the standard 1990 algorithm. One key per word is enough, because every match must also pass
 * an edit distance and a common-word list.
 */

/** "Zoë" equals "Zoe"; "O'Brien" folds to "obrien". */
export function foldLetters(word: string): string {
  return word
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
}

/** Fold first: `metaphone(foldLetters(w))`. */
export function metaphone(word: string): string {
  // "phillips" and "philips" are the same name.
  const w = word.toLowerCase().replace(/[^a-z]/g, "").replace(/([a-z])\1+/g, "$1");
  if (!w) return "";
  const out: string[] = [];
  let i = 0;
  const push = (...cs: string[]) => out.push(...cs);
  const at = (n: number) => w[i + n] ?? "";
  const isVowel = (c: string) => "aeiou".includes(c);

  // The first letter of these pairs is silent.
  if (w.startsWith("kn") || w.startsWith("gn") || w.startsWith("pn") || w.startsWith("wr") || w.startsWith("ps")) {
    i = 1;
  } else if (w.startsWith("x")) {
    push("S");
    i = 1;
  } else if (w.startsWith("wh")) {
    push("W");
    i = 2;
  }
  // The first letter follows the same rules, so "catherine" and "katherine" share a key. Consonants give upper
  // case, an initial vowel lower case.

  while (i < w.length) {
    const c = w[i];
    const prev = i > 0 ? w[i - 1] : "";
    const next = at(1);
    const next2 = at(2);
    switch (c) {
      case "a":
      case "e":
      case "i":
      case "o":
      case "u":
        if (i === 0 && out.length === 0) push(c); // the first vowel sounds, the rest are silent
        break;
      case "b":
        if (!(prev === "m" && i === w.length - 1)) push("B"); // "lamb" ends in an M
        break;
      case "c":
        if (next === "h" && prev !== "s") {
          // CH -> X ("chair"), but SCH keeps its K ("school").
          push("X");
          i += 1;
        } else if (next === "i" && next2 === "a") {
          push("X"); // CIA -> X ("special")
        } else if (next === "k" || next === "q") {
          push("K"); // CK, CQ are one K
          if (next === "k") i += 1;
        } else if ("eiy".includes(next)) {
          push("S"); // CE, CI, CY -> S
        } else {
          push("K");
        }
        break;
      case "d":
        if (next === "g" && "eiy".includes(next2)) {
          push("J"); // DGE, DGI, DGY -> J ("edge", "edgier")
          i += 2;
        } else {
          push("D");
        }
        break;
      case "g":
        if (next === "h") {
          if (isVowel(at(2))) push("G"); // "ghost" keeps its G sound
          i += 1; // the H is silent either way
        } else if (next === "n" && (i + 2 === w.length || w.slice(i + 1).startsWith("ned"))) {
          // silent G in -GN, -GNED ("sign", "signed")
        } else if ("eiy".includes(next) && prev !== "g") {
          push("J"); // GE, GI, GY -> J, but not in GG
        } else {
          push("G");
        }
        break;
      case "h":
        if (isVowel(prev) && !isVowel(next)) break; // silent after a vowel with none following
        push("H");
        break;
      case "k":
        if (prev !== "c") push("K"); // the C in CK, CQ already pushed one K
        break;
      case "p":
        if (next === "h") {
          push("F");
          i += 1;
        } else {
          push("P");
        }
        break;
      case "s":
        if (next === "h") {
          push("X"); // SH -> X
          i += 1;
        } else if (next === "i" && (next2 === "o" || next2 === "a")) {
          push("X"); // SIO, SIA -> X ("mission", "asia")
          i += 2;
        } else {
          push("S");
        }
        break;
      case "t":
        if (next === "i" && (next2 === "o" || next2 === "a")) {
          push("X"); // TIO, TIA -> X ("nation")
          i += 2;
        } else if (next === "h") {
          push("0"); // TH -> theta, distinct from T
          i += 1;
        } else if (next === "c" && next2 === "h") {
          i += 1; // silent T in TCH; the CH still sounds
        } else {
          push("T");
        }
        break;
      case "v":
        push("F");
        break;
      case "w":
        if (isVowel(next)) push("W");
        break;
      case "x":
        push("K", "S");
        break;
      case "y":
        if (isVowel(next)) push("Y");
        break;
      case "z":
        push("S");
        break;
      case "f":
        push("F");
        break;
      case "j":
        push("J");
        break;
      case "l":
        push("L");
        break;
      case "m":
        push("M");
        break;
      case "n":
        push("N");
        break;
      case "q":
        push("K");
        break;
      case "r":
        push("R");
        break;
      default:
        break;
    }
    i += 1;
  }
  return out.join("");
}

/** Computed over a band, so distant pairs cost nothing. */
export function withinEditDistance(a: string, b: string, max: number): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let x = 1; x <= a.length; x++) {
    const row = [x];
    let best = x;
    const lo = Math.max(1, x - max);
    const hi = Math.min(b.length, x + max);
    for (let j = 1; j <= b.length; j++) {
      if (j < lo || j > hi) {
        row.push(Infinity);
        continue;
      }
      const cost = a[x - 1] === b[j - 1] ? 0 : 1;
      const v = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      row.push(v);
      if (v < best) best = v;
    }
    if (best > max) return false;
    prev = row;
  }
  return prev[b.length] <= max;
}

/**
 * Speech recognition is least sure of a final "s", and a term ending in "x" is written out ("codefoks" for
 * "Codefox"). Only the tail is forgiven, never a middle letter.
 */
export function dropTrailingS(word: string): string {
  return word.endsWith("s") ? word.slice(0, -1) : word;
}

/**
 * Over the longer spelling: one edit up to eight letters, two to fourteen, three beyond. Tight on purpose:
 * "sultan" is two edits from "Zoltan" with the same key, and must be refused.
 */
export function fuzzyEditBudget(len: number): number {
  if (len <= 8) return 1;
  if (len <= 14) return 2;
  return 3;
}
