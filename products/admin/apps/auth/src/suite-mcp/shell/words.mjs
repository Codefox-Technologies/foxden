import { defineCommand } from "just-bash";
import { Refused } from "./posix.mjs";

export const refuse = (why) => {
  throw new Refused(why);
};
export const say = (stdout, exitCode = 0, stderr = "") => ({ stdout, stderr, exitCode });

/** What it refuses, or cannot read as text, is an error with exit 2, and nothing is written. */
export const command = (name, does) =>
  defineCommand(name, async (argv, ctx) => {
    try {
      return await does(argv, ctx);
    } catch (error) {
      return say("", 2, `${name}: ${error instanceof Error ? error.message : "failed"}\n`);
    }
  });

/**
 * `-rnk2`, `-k 2`, `--key=2`. `takes` maps each letter to whether it has a value; `long` maps a long name to
 * its letter. `odd` may take a word first (`head -5`), and `stop` ends at the first word that is no flag.
 */
export function read(argv, takes, long = {}, { odd = () => false, stop = false } = {}) {
  const flags = [];
  const words = [];
  const known = () => `It takes: ${Object.keys(takes).map((f) => `-${f}`).join(" ")}`;
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i];
    const value = () => (++i < argv.length ? argv[i] : refuse(`${word} needs a value`));
    if (word === "--" || (stop && !/^-./.test(word))) {
      words.push(...argv.slice(word === "--" ? i + 1 : i));
      break;
    }
    if (odd(word, flags)) continue;
    if (!/^-./.test(word)) words.push(word);
    else if (word.startsWith("--")) {
      const [, name, given] = /^--([^=]+)(?:=([^]*))?$/.exec(word) ?? [];
      const flag = long[name];
      if (!flag) refuse(`there is no --${name} here. ${known()}`);
      if (given !== undefined && !takes[flag]) refuse(`--${name} takes no value`);
      flags.push([flag, takes[flag] ? given ?? value() : true]);
    } else {
      for (let at = 1; at < word.length; at++) {
        const flag = word[at];
        if (!(flag in takes)) refuse(`there is no -${flag} here. ${known()}`);
        if (takes[flag]) {
          flags.push([flag, word.slice(at + 1) || value()]);
          break;
        }
        flags.push([flag, true]);
      }
    }
  }
  const all = new Map();
  for (const [flag, given] of flags) all.set(flag, [...(all.get(flag) ?? []), given]);
  return { words, flags, has: (f) => all.has(f), last: (f, otherwise) => all.get(f)?.at(-1) ?? otherwise, all: (f) => all.get(f) ?? [] };
}

export const count = (text) => (/^\d+$/.test(text) ? Number(text) : refuse(`${text} is not a number`));

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export function decode(bytes, file) {
  try {
    return utf8.decode(bytes);
  } catch {
    return refuse(`${file === "-" ? "the input" : file} is not UTF-8 text`);
  }
}

export async function bytes(ctx, file) {
  if (file === "-" || file === "/dev/stdin") return Buffer.from(ctx.stdin, "latin1");
  return ctx.fs.readFileBuffer(ctx.fs.resolvePath(ctx.cwd, file));
}
export const why = (error) => (error.code === "ENOENT" || /ENOENT/.test(error.message) ? "No such file or directory" : /EISDIR/.test(error.message) ? "Is a directory" : /EACCES/.test(error.message) ? "Permission denied" : error.message);

/** What could not be read is said in `errors`. */
export async function texts(name, ctx, files) {
  const found = [];
  let errors = "";
  for (const file of files.length ? files : ["-"]) {
    try {
      found.push({ file, text: decode(await bytes(ctx, file), file) });
    } catch (error) {
      if (error instanceof Refused) throw error;
      errors += `${name}: ${file}: ${why(error)}\n`;
    }
  }
  return { found, errors };
}
/** A last one without its newline too. */
export const lines = (text) => {
  const all = text.split("\n");
  if (all.at(-1) === "") all.pop();
  return all;
};
export const joined = (all) => (all.length ? `${all.join("\n")}\n` : "");
