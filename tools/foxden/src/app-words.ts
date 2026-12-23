/**
 * An app named as a plain word after the command: `foxden logs customers` is `foxden logs --product fennec`, the flag
 * every command reads. The word is any name the app goes by (its plain name, the product's own, its id).
 */
import { canonicalProductId, displayWord, productWords, productWordsHint } from "./catalog.ts";
import { didYouMean, GLOBAL_FLAGS, truncateArg } from "./term/usage.ts";

/** Flags of the commands that take an app word, whose next word is their value and no app. */
const VALUED: ReadonlySet<string> = new Set([
  ...GLOBAL_FLAGS.valued,
  "--grep", "--exclude", "--level", "-C", "--since", "--until", "--tail", "--install-dir", "--check", "--service", "--domain", "--lines", "--out",
]);

/** Where the words that are neither flags nor a flag's value stand in `args`. */
export function wordsAt(args: readonly string[], valued: ReadonlySet<string> = VALUED): number[] {
  const at: number[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") return [...at, ...args.slice(i + 1).map((_, n) => i + 1 + n)];
    if (valued.has(arg)) i++;
    else if (!arg.startsWith("-")) at.push(i);
  }
  return at;
}

/** `args` with its leading app word turned into `--product <id>`, or why a word is no app. A command that also takes
 * words of its own ("one") keeps one it does not know. */
export function withAppWord(args: readonly string[], takes: "one" | "only"): { args: string[] } | { problem: string } {
  const first = wordsAt(args)[0];
  if (first === undefined || args.some((a) => a === "--product" || a.startsWith("--product="))) return { args: [...args] };
  const word = args[first]!;
  const id = canonicalProductId(word);
  if (id !== null) return { args: [...args.slice(0, first), "--product", id, ...args.slice(first + 1)] };
  return takes === "one" ? { args: [...args] } : { problem: noSuchApp(word) };
}

/** Every word is an app: their ids, in the order given, once each; a comma list counts as several. */
export function appIds(words: readonly string[]): { ids: string[] } | { problem: string } {
  const ids: string[] = [];
  for (const word of words.flatMap((w) => w.split(",")).map((w) => w.trim()).filter((w) => w !== "")) {
    const id = canonicalProductId(word);
    if (id === null) return { problem: noSuchApp(word) };
    if (!ids.includes(id)) ids.push(id);
  }
  return { ids };
}

export function noSuchApp(word: string): string {
  const near = didYouMean(word.trim().toLowerCase(), productWords());
  const meant = near === null ? null : canonicalProductId(near);
  return `there is no app called "${truncateArg(word)}".${meant === null ? "" : ` Did you mean ${displayWord(meant)}?`}\n  → the apps: ${productWordsHint()}`;
}
