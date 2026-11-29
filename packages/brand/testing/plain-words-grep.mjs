// G4's grep half: the plain-words list over a product's source, for the words
// it writes itself. It reads string literals and JSX text that look like copy
// (a space in them, or a capitalised word), never code keys such as
// `kind === "mirrored"`, so a hit is a sentence a person could read.
//
//   node packages/brand/testing/plain-words-grep.mjs <dir>... [--product <token id>] [--ignore <path part>]...
//
// Exit 1 lists each hit with its file and line. In a test:
//   assert.deepEqual(grepPlainWords(['app', 'components'], { product: 'library' }), []);
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPlainWords, plainWordsFor } from './plain-words.mjs';

const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const SKIP = new Set(['node_modules', '.next', 'dist', 'build', 'coverage', '.turbo', 'generated']);

function* files(path, ignore) {
  if (ignore.some((part) => path.includes(part))) return;
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isFile()) {
    if (SOURCE.test(path) && !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path)) yield path;
    return;
  }
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || SKIP.has(entry.name)) continue;
    yield* files(join(path, entry.name), ignore);
  }
}

/** Copy-looking pieces of a source file with their line: string literals and JSX text. */
export function copyIn(source) {
  const pieces = [];
  const lineAt = (index) => source.slice(0, index).split('\n').length;
  // A template literal's \${...} is code, not copy.
  for (const match of source.matchAll(/(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) pieces.push({ text: match[2].replace(/\$\{[^}]*\}/g, ' '), line: lineAt(match.index) });
  // JSX text: from a tag's end to a closing tag, or to a tag after a space (never a generic's Type<T>),
  // with nothing in it that reads as an expression.
  for (const match of source.matchAll(/>([^<>{}\n]*[A-Za-z][^<>{}\n]*?)(?:<\/|\s<[A-Za-z])/g)) if (!/[=;&|()]/.test(match[1])) pieces.push({ text: match[1], line: lineAt(match.index) });
  return pieces.filter((piece) => /\s/.test(piece.text.trim()) || /^[A-Z][a-z]/.test(piece.text.trim()));
}

/**
 * Every plain-words hit in the copy under `paths`: `{ file, line, text, term, instead }`.
 * `product` adds its section of the list, `extra` its own entries, `ignore`
 * skips any path containing one of its parts (a screen for whoever runs the instance).
 */
export function grepPlainWords(paths, { product, extra, ignore = [], root = process.cwd() } = {}) {
  const entries = plainWordsFor({ product, extra });
  const hits = [];
  for (const path of paths) for (const file of files(resolve(root, path), ignore)) {
    for (const piece of copyIn(readFileSync(file, 'utf8'))) {
      for (const hit of findPlainWords(piece.text, entries)) hits.push({ file: relative(root, file), line: piece.line, ...hit });
    }
  }
  return hits;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const paths = [], ignore = [];
  let product;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--product') product = args[++i];
    else if (args[i] === '--ignore') ignore.push(args[++i]);
    else paths.push(args[i]);
  }
  const hits = grepPlainWords(paths.length ? paths : ['.'], { product, ignore });
  for (const hit of hits) console.log(`${hit.file}:${hit.line}: "${hit.text}" (${hit.term})${hit.instead ? `: say ${hit.instead}` : ''}`);
  console.log(hits.length ? `${hits.length} plain-words ${hits.length === 1 ? 'hit' : 'hits'}` : 'No plain-words hits.');
  process.exitCode = hits.length ? 1 : 0;
}
