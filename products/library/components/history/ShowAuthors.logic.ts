import type { Node } from "@tiptap/pm/model";
import { personHueMap, type PersonHue } from "@/packages/brand/react/person-hues";
import { diffComm } from "@/lib/doc/diff";
import type { AuthorFace, AuthoredBlock, AuthoredVersion } from "@/lib/history/authors";

/**
 * Show authors' pure half (ShowAuthors.tsx draws it): the key's names and counts, what a block's card says, and which
 * block of the live page each attributed block is. Client-safe on purpose: lib/history/authors.ts and
 * components/history/provenance.tsx reach the database, so the few words this needs from them are mirrored here and
 * held to theirs by ShowAuthors.logic.test.ts.
 */

/** `BLOCK_TEXT_CHARS` (lib/history/authors.ts): how much of a block's text the server sends. */
export const TEXT_CHARS = 120;

/** An author as a reader sees them, as provenance.tsx's `authorLabel`: a git author's address and "(imported)" dropped. */
export function authorLabel(author: string): string {
  return author.replace(/ \(imported\)$/, "").replace(/\s*<[^<>]*>\s*/g, " ").trim() || author;
}

const AI = "Written by ";
/** An AI's write, as `machineWord` says it ("Written by Claude", "Written by an AI"). */
const aiClient = (v: AuthoredVersion) => (v.machine?.startsWith(AI) ? v.machine.slice(AI.length) : null);
const people = (v: AuthoredVersion) => v.authors.map(authorLabel);
/** A version's authors as faces with the names a reader sees, in `authors`' order. */
export const facesOf = (v: AuthoredVersion): Array<AuthorFace & { name: string }> => v.faces.map((f, i) => ({ ...f, name: authorLabel(v.authors[i] ?? "") }));
const joined = (names: string[]) => names.join(" and ");
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Who wrote a version, as its card says it. A machine's line carries the machine's word (`machine`, drawn as History
 * draws it, VersionMachineLine) and then on whose behalf, in History's words: an AI writes "for" a person, an import is
 * "written by" its author, anything else "by". A restore is "Restored by"; a person's own edit is their names.
 */
export function cardWho(v: AuthoredVersion): { machine: string | null; text: string } {
  const names = joined(people(v));
  if (v.machine) {
    const connector = aiClient(v) !== null ? "for" : v.channel === "import" ? "written by" : "by";
    return { machine: v.machine, text: names ? `${connector} ${names}` : "" };
  }
  if (v.channel === "restore") return { machine: null, text: names ? `Restored by ${names}` : "Restored" };
  return { machine: null, text: names || "Someone" };
}

/** The whole card line's who, as plain words, for a mark's accessible name. */
export function cardWhoText(v: AuthoredVersion): string {
  const { machine, text } = cardWho(v);
  return machine ? [machine, text].filter(Boolean).join(" ") : text;
}

/** Where "Open this version" goes: the version compared with the one before it, or the first version alone. */
export function versionHref(pageId: string, n: number): string {
  return `/p/${pageId}/history/compare?from=${Math.max(1, n - 1)}&to=${n}`;
}

/** One name in the key: who, how many blocks they wrote, and which versions those are (null: before the walk). */
export interface KeyEntry {
  id: string;
  name: string;
  count: number;
  versions: Set<number | null>;
  /** The person this name stands for (for an AI's write, the person it wrote for); null for "Someone" and the blocks from before the walk. */
  face: (AuthorFace & { name: string }) | null;
  /** The AI that wrote for `face` ("Claude"), or null for a person's own words. */
  ai: string | null;
}

/** The key's id for the blocks written before the walk's first version. */
export const BEFORE = "before";

/**
 * The names a version credits, each counted on its own in the key: each person, and an AI's write as "Claude for
 * Mo" (the AI and the person it wrote for together, never the person alone).
 */
function namesOf(v: AuthoredVersion): Array<Pick<KeyEntry, "id" | "face" | "ai">> {
  const names = people(v);
  const client = aiClient(v);
  const faces = facesOf(v);
  const face = (i: number) => faces[i] ?? null;
  if (client !== null) return names.length ? names.map((n, i) => ({ id: `${capital(client)} for ${n}`, face: face(i), ai: capital(client) })) : [{ id: capital(client), face: null, ai: capital(client) }];
  return names.length ? names.map((n, i) => ({ id: n, face: face(i), ai: null })) : [{ id: "Someone", face: null, ai: null }];
}

/**
 * The key: every name that wrote a block of the page as it reads now, in the order they first appear in it, with how
 * many blocks each wrote, and last the blocks written before the walk's first version (`from`).
 */
export function buildKey(blocks: readonly AuthoredBlock[], versions: readonly AuthoredVersion[]): KeyEntry[] {
  const byNumber = new Map(versions.map((v) => [v.number, v]));
  const entries = new Map<string, KeyEntry>();
  let before: KeyEntry | null = null;
  for (const block of blocks) {
    const v = block.version === null ? undefined : byNumber.get(block.version);
    if (!v) {
      before ??= { id: BEFORE, name: "", count: 0, versions: new Set(), face: null, ai: null };
      before.count++;
      before.versions.add(block.version);
      continue;
    }
    for (const credit of namesOf(v)) {
      const entry = entries.get(credit.id) ?? { ...credit, name: credit.id, count: 0, versions: new Set() };
      entry.count++;
      entry.versions.add(v.number);
      entries.set(credit.id, entry);
    }
  }
  return before ? [...entries.values(), before] : [...entries.values()];
}

/**
 * Each person's colour on this page (den canon 7.9, `personHueMap`): one hue per person, no two people sharing one,
 * the people who wrote the most of the page first in the key keeping their own. An AI's write wears the colour of the
 * person it wrote for.
 */
export function huesOf(key: readonly KeyEntry[]): Map<string, PersonHue> {
  return personHueMap(key.flatMap((k) => (k.face ? [{ id: k.face.id }] : [])));
}

/** How a block's mark is drawn: the colour of each person who wrote it (two for a part written together), and whether an AI wrote it for them. */
export interface Paint {
  hues: PersonHue[];
  ai: boolean;
}

export function paintOf(v: AuthoredVersion | undefined, hues: ReadonlyMap<string, PersonHue>): Paint {
  if (!v) return { hues: [], ai: false };
  const own = [...new Set(v.faces.flatMap((f) => (hues.has(f.id) ? [hues.get(f.id)!] : [])))];
  return { hues: own, ai: aiClient(v) !== null };
}

/** A mark's paint as a CSS background: the person's colour, or the colours of a part written together stacked top to bottom; none for no one known. */
export function paintCss(hues: readonly PersonHue[]): string | undefined {
  if (!hues.length) return undefined;
  if (hues.length === 1) return `var(--fx-person-${hues[0]}-mark)`;
  const step = 100 / hues.length;
  return `linear-gradient(to bottom, ${hues.map((h, i) => `var(--fx-person-${h}-mark) ${i * step}% ${(i + 1) * step}%`).join(", ")})`;
}

/** A key entry's words: the first says what its number counts ("Mo (12 parts)"), the rest only the number ("Corwin (3)"). */
export function keyLabel(entry: KeyEntry, first: boolean, from: number): string {
  const name = entry.id === BEFORE ? `Before version ${from}` : entry.name;
  return `${name} (${first ? `${entry.count} ${entry.count === 1 ? "part" : "parts"}` : entry.count})`;
}

/** A doc's leaf blocks with where each starts, in `blocksIn`'s order (lib/history/diff.ts: the same test, the same walk). */
export function blocksAt(doc: Node): Array<{ node: Node; pos: number }> {
  const out: Array<{ node: Node; pos: number }> = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock && !(node.isBlock && node.isLeaf)) return true;
    out.push({ node, pos });
    return false;
  });
  return out;
}

/** A block's text as the server sends it (`textContent`, cut at `TEXT_CHARS`), its white space folded, to compare. */
const key = (text: string) => text.slice(0, TEXT_CHARS).replace(/\s+/g, " ").trim();

/**
 * Which attributed block each block of the live page is. The live page and the version the attribution read can
 * differ (typed since it was saved, or saved since it was read), so the two are compared by their text, in order:
 * a block the same in both is marked, one that differs is not. `stale` says some block with words in it differs.
 * A version whose text the server withholds (every text empty: a version flagged for a credential) is matched by
 * place alone, and only while both have the same number of blocks.
 */
export function matchBlocks(attributed: readonly string[], live: readonly string[]): { at: Array<number | null>; stale: boolean } {
  const withheld = attributed.length > 0 && attributed.every((t) => t === "") && live.some((t) => t.trim() !== "");
  if (withheld) {
    const same = attributed.length === live.length;
    return { at: live.map((_, i) => (same ? i : null)), stale: !same };
  }
  const a = attributed.map(key);
  const b = live.map(key);
  const at: Array<number | null> = b.map(() => null);
  const chunks = diffComm(a, b);
  if (!chunks) return { at, stale: true };
  let i = 0;
  let j = 0;
  let stale = false;
  for (const chunk of chunks) {
    if ("common" in chunk) {
      for (let n = 0; n < chunk.common.length; n++) at[j++] = i++;
      continue;
    }
    if (chunk.buffer1.some((t) => t !== "") || chunk.buffer2.some((t) => t !== "")) stale = true;
    i += chunk.buffer1.length;
    j += chunk.buffer2.length;
  }
  return { at, stale };
}
