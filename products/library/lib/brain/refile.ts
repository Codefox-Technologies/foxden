/**
 * A page the brain keeps, brought up to date onto what people wrote on it (a call's notes, B2; a
 * briefing's re-run, B4). The brain remembers its own last text for the page (a call page's `filed_markdown`, a
 * briefing's `brain_filed_texts` row, 0100), which holds nothing a person wrote, and `refile` applies what changed
 * between that and its new text to the page as it stands. Pure but for `ownTextBefore`, which reads a page's versions.
 */
import { asc, eq } from "drizzle-orm";
import type { Node } from "@tiptap/pm/model";
import type { Db } from "@/lib/db/client";
import { versions } from "@/lib/db/schema";
import { blockKey } from "@/lib/doc/codec";
import { blocksOf, markdownOf, mergeBlocks, sameBlocks } from "@/lib/write/merge";
import { versionSessions } from "./listen/scrub";
import { brainsOwn, fromBrainProposals, type Brain } from "./whose";

/** Whether two texts say the same thing, block for block: a page's text as saved and as the brain rendered it. */
export const same = (a: string | null, b: string) => a !== null && sameBlocks(blocksOf(a), blocksOf(b));

/**
 * The brain's new text, onto the page as it stands. `filed` is the brain's own last text for the page, `live` the page
 * now, `markdown` the brain's new text.
 *
 * - **Nobody changed the page:** it is replaced, as it always was.
 * - **A person changed or added something:** what changed between the brain's last text and its new one is applied to
 *   the page (the write path's three-way merge, lib/write/merge.ts, block by block). `filed` holds nothing but the
 *   brain's own text, so nothing a person wrote can be taken out by it: their lines stay where they are.
 * - **A passage both changed** (the merge's clash, which is also what it calls two changes next to each other) is read
 *   again (`settle`): where the person only added blocks there, the brain's new passage is taken and theirs put back
 *   where they stood, and it is no clash; where they rewrote or removed what the brain then changed, the page keeps
 *   the person's (`merged`), and the brain's new text for it is beside (`clashed`: the page with those passages as the
 *   brain now writes them, the person's added blocks still in them).
 * - **Nothing remembered and nothing to work it out from** (`filed` null: a page whose first version is not the
 *   brain's): the page is never rewritten. The new text is `clashed`, for a person to take or leave.
 */
export function refile(filed: string | null, live: string, markdown: string): { merged: string; clashed: string | null } {
  if (filed === null) return { merged: live, clashed: same(live, markdown) ? null : markdown };
  if (same(filed, live)) return { merged: markdown, clashed: null };
  const merged = mergeBlocks(filed, live, markdown);
  if (!merged.clashes.length) return { merged: merged.markdown, clashed: null };
  const page: Node[] = [];
  const suggested: Node[] = [];
  let clashed = false;
  let at = 0;
  for (const clash of [...merged.clashes].sort((x, y) => x.from - y.from)) {
    const between = merged.blocks.slice(at, clash.from);
    const settled = settle(blocksOf(clash.base), blocksOf(clash.live), blocksOf(clash.incoming));
    page.push(...between, ...(settled.clean ? settled.blocks : merged.blocks.slice(clash.from, clash.to)));
    suggested.push(...between, ...settled.blocks);
    clashed ||= !settled.clean;
    at = clash.to;
  }
  const rest = merged.blocks.slice(at);
  return { merged: markdownOf([...page, ...rest]), clashed: clashed ? markdownOf([...suggested, ...rest]) : null };
}

/**
 * One clashing passage, read for what the person did to it: `base` the brain's last text for it, `live` the page's,
 * `incoming` the brain's new text. Between the blocks of `base` the page still has, a block of the brain's that is gone
 * was taken out or rewritten by the person: the first block of the same kind they have there stands in its place.
 * Every other block of theirs is one they added, and is put into `incoming` after the block it followed, or the nearest
 * one before it that the brain kept, or first. `clean` when adding is all the person did there: nothing of theirs is
 * given up by taking `blocks`. Otherwise `blocks` is what the brain suggests for the passage, their additions in it.
 */
function settle(base: Node[], live: Node[], incoming: Node[]): { blocks: Node[]; clean: boolean } {
  const [o, a, b] = [base, live, incoming].map((blocks) => blocks.map(blockKey)) as [string[], string[], string[]];
  // The longest run of the brain's blocks the page still has, in order: lcs[i][j] over o[i..] and a[j..].
  const lcs = Array.from({ length: o.length + 1 }, () => new Array<number>(a.length + 1).fill(0));
  for (let i = o.length - 1; i >= 0; i--) for (let j = a.length - 1; j >= 0; j--) lcs[i]![j] = o[i] === a[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  // Each gap between kept blocks: the brain's blocks gone from it, the person's blocks in it, and the kept block before it (-1: none).
  const gaps: Array<{ after: number; gone: Node[]; theirs: Node[] }> = [];
  let [i, j, kept] = [0, 0, -1];
  const gap = () => (gaps.at(-1)?.after === kept ? gaps.at(-1)! : gaps[gaps.push({ after: kept, gone: [], theirs: [] }) - 1]!);
  while (i < o.length || j < a.length) {
    if (i < o.length && j < a.length && o[i] === a[j]) {
      kept = i;
      i++;
      j++;
    } else if (j < a.length && (i === o.length || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) gap().theirs.push(live[j++]!);
    else gap().gone.push(base[i++]!);
  }
  const out = [...incoming];
  const keys = [...b];
  // From the last gap to the first, so each addition lands before the ones after it.
  for (const g of gaps.reverse()) {
    const added = [...g.theirs];
    for (const gone of g.gone) {
      const at = added.findIndex((n) => n.type === gone.type);
      if (at >= 0) added.splice(at, 1);
    }
    let anchor = -1;
    for (let k = g.after; k >= 0 && anchor < 0; k--) anchor = keys.indexOf(o[k]!);
    out.splice(anchor + 1, 0, ...added);
    keys.splice(anchor + 1, 0, ...added.map(() => ""));
  }
  return { blocks: out, clean: gaps.every((g) => !g.gone.length) };
}

/**
 * The brain's own text for a page filed before it was remembered (0100: a call page's `filed_markdown` is NULL on every
 * row from before, and a briefing from before has no row): the newest of the page's first versions that are all the brain's own (lib/brain/whose.ts). No person wrote
 * anything before it, so it holds nothing but the brain's text, which is all `refile` needs of it; a later version the
 * brain merged a person's lines into is never taken for it. Null where the page's first version is not the brain's.
 */
export async function ownTextBefore(db: Db, pageId: string, brain: Brain): Promise<string | null> {
  const all = await db.select({ number: versions.number, markdown: versions.markdown, authorIds: versions.authorIds, mcpSessionId: versions.mcpSessionId }).from(versions).where(eq(versions.pageId, pageId)).orderBy(asc(versions.number));
  const sessions = await versionSessions(db, pageId, all);
  const from = await fromBrainProposals(db, pageId, brain);
  let own: string | null = null;
  for (const v of all) {
    if (!brainsOwn(v, from, brain, sessions.get(v.number))) break;
    own = v.markdown ?? own;
  }
  return own;
}
