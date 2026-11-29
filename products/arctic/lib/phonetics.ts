/**
 * Phonetic and distance primitives for the glossary's fuzzy pass
 * (lib/glossary.ts). Pure, dependency-free, tested directly
 * (lib/phonetics.test.ts).
 *
 * `metaphone` is Lawrence Philips' standard Metaphone (1990): doubled letters
 * collapse, vowels after the first letter fall silent, consonants collapse
 * into classes (C/K/Q -> K, S/Z, PH -> F, TH -> 0, CH/SH -> X, initial
 * KN/GN/WR/PS fall silent, GH silent before nothing), so the ways a speech
 * recognizer misspells a name ("Zoltan" -> "soltan", "Mendes" -> "mendez",
 * "Katherine" -> "Catherine") land on one key. Double Metaphone's secondary
 * keys exist mainly for cross-language spellings; here every phonetic match
 * must ALSO pass a bounded edit distance and a common-word blocklist before
 * anything is written, so the single key carries the confidence the ticket
 * asks for without a second algorithm to test.
 */

/**
 * `word` folded for comparison: diacritics stripped, lowercased, letters only.
 * "Zoë" and "Zoe" compare equal; "O'Brien" folds to "obrien".
 */
export function foldLetters(word: string): string {
  return word
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
}

/** Standard Metaphone over an ASCII word (fold first: `metaphone(foldLetters(w))`). */
export function metaphone(word: string): string {
  // Doubled letters sound once ("phillips" and "philips" are the same name).
  const w = word.toLowerCase().replace(/[^a-z]/g, "").replace(/([a-z])\1+/g, "$1");
  if (!w) return "";
  const out: string[] = [];
  let i = 0;
  const push = (...cs: string[]) => out.push(...cs);
  const at = (n: number) => w[i + n] ?? "";
  const isVowel = (c: string) => "aeiou".includes(c);

  // Initial clusters: the first letter of these pairs is silent.
  if (w.startsWith("kn") || w.startsWith("gn") || w.startsWith("pn") || w.startsWith("wr") || w.startsWith("ps")) {
    i = 1;
  } else if (w.startsWith("x")) {
    push("S");
    i = 1;
  } else if (w.startsWith("wh")) {
    push("W");
    i = 2;
  }
  // Otherwise the first letter goes through the same rules as every other,
  // so "catherine" and "katherine" land on one key the way "soltan" and
  // "zoltan" do. Consonants emit upper case, an initial vowel a lower case
  // letter; every key is built the same way, which is all equality needs.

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

/**
 * True when `a` and `b` are within `max` Levenshtein edits, computed over a
 * band so distant pairs cost nothing (early exit on the length gap).
 */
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
 * One word-final "s" dropped: the sound ASR spells most inconsistently. A
 * term ending in "x" is heard /ks/ and written out ("codefoks" for
 * "Codefox"), which a raw letter distance counts as two edits while the
 * metaphone keys sit equal (x emits KS); plurals and possessives wobble the
 * same way. Comparisons drop it from either side before measuring, so it is
 * the spelling's tail that forgives, never a middle letter. A word that is
 * exactly the term plus "s" never reaches the distance anyway: its key ends
 * in an extra S, so the key equality already refused it.
 */
export function dropTrailingS(word: string): string {
  return word.endsWith("s") ? word.slice(0, -1) : word;
}

/**
 * How many edits a fuzzy match may differ by, over the LONGER of the two
 * spellings: one edit up to eight letters, two to fourteen, three beyond. Tight
 * on purpose: phonetic equality alone would accept "sultan" for "Zoltan" (two
 * edits), and the first budget step must refuse it; one edit to eight letters
 * also refuses "soltana", a name in its own right that sits two edits and one
 * shared key from "Zoltan". A speech model's mishearing of a name that short
 * is one phone off; longer spellings get the second and third edit.
 */
export function fuzzyEditBudget(len: number): number {
  if (len <= 8) return 1;
  if (len <= 14) return 2;
  return 3;
}
