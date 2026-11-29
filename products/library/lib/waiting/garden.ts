/**
 * The gardener's mark and merge suggestions as Waiting for you reads them (H10).
 * The gardener (lib/brain/garden/run.ts `samePairs`, H9) files each as a comment opening a thread on a page: on a file
 * that looks like another format of a doc ("mark it a rendition"), or on the one of two docs with one title that
 * fewer pages link to ("merge it into the other"). The comment's idempotency key is the pair, for good:
 * `garden:rendition:<hash of file, doc>` or `garden:merge:<hash of both, sorted>`, so a pair is suggested once ever,
 * whatever becomes of the thread.
 *
 * The hash is one way, so the other page is read from the comment's own words (the doc's title, the other page's id)
 * and then proved against the key: a page is the other end only when the key made from the two is the thread's key.
 * Nothing here trusts the words alone, and nothing here writes.
 *
 * **Whose a comment is.** A key is whatever its writer sends, so a key alone proves nothing: a comment is the
 * gardener's only when it was written in a brain run (its session a `brn_` id, which only lib/brain/runs.ts mints; an
 * MCP caller's are `mcs_` or `ais_`, a screen's none), by an agent identity, as the first comment of its thread
 * (`gardenerComment`, the one predicate every reader of these threads uses). And the prefix is reserved
 * (`gardenKeyRefusal`): a comment or a proposal whose key starts `garden:` is refused unless a brain run writes it.
 */
import { createHash } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";

export type GardenPair = "rendition" | "merge";

/** The two kinds of key, as SQL `LIKE` patterns. */
export const GARDEN_PAIR_PATTERNS = { rendition: "garden:rendition:%", merge: "garden:merge:%" } as const;

/** The brain's own prefix for idempotency keys: only a brain run writes one. */
export const GARDEN_KEY_PREFIX = "garden:";
/** Whether a session id is a brain run's (lib/brain/runs.ts mints them; nothing a caller sends is one). */
export const isBrainRun = (session: string | null | undefined): boolean => !!session && session.startsWith("brn_");

/** Why a write may not use this idempotency key, or null: a `garden:` key is the gardener's, from a brain run only. */
export function gardenKeyRefusal(key: string, session: string | null | undefined): string | null {
  return key.startsWith(GARDEN_KEY_PREFIX) && !isBrainRun(session) ? "Idempotency keys beginning garden: are the gardener's own. Send another key." : null;
}

/**
 * SQL: the comment aliased `k` is one of the gardener's mark or merge suggestions (`what` narrows it to one): a pair's
 * key, written in a brain run (`brn_`), by an agent identity, and the first comment of its thread. Deleted or not is the
 * caller's to say (a deleted one is still a pair suggested before). Its first two clauses are the partial index's
 * (0082, `comments_gardener_idx`), word for word, so the planner uses it.
 */
export function gardenerComment(k: string, what?: GardenPair): SQL {
  if (!/^[a-z_][a-z0-9_]*$/.test(k)) throw new Error("gardenerComment: an alias, not SQL");
  const pair = what ? `${k}.idempotency_key LIKE '${GARDEN_PAIR_PATTERNS[what]}'` : `(${k}.idempotency_key LIKE '${GARDEN_PAIR_PATTERNS.rendition}' OR ${k}.idempotency_key LIKE '${GARDEN_PAIR_PATTERNS.merge}')`;
  return sql.raw(
    `${k}.idempotency_key LIKE 'garden:%' AND ${k}.mcp_session_id LIKE 'brn\\_%' AND ${pair}` +
      ` AND EXISTS (SELECT 1 FROM users gu WHERE gu.organisation_id = ${k}.organisation_id AND gu.id = ${k}.author_id AND gu.kind = 'agent')` +
      ` AND NOT EXISTS (SELECT 1 FROM comments gf WHERE gf.thread_id = ${k}.thread_id AND (gf.created_at, gf.id) < (${k}.created_at, ${k}.id))`,
  );
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 40);

/**
 * The key the gardener files a pair under: `pairKey` in lib/brain/garden/run.ts, which is wire format once written
 * (it is the comment's idempotency key). A rendition is (file, doc) in that order; a merge is the two pages sorted.
 */
export function gardenPairKey(what: GardenPair, a: string, b: string): string {
  return `garden:${what}:${hash(what === "rendition" ? `${a}\n${b}` : [a, b].sort().join("\n"))}`;
}

/** Which suggestion a comment's key makes it, or null for any other comment. */
export function pairOf(key: string): GardenPair | null {
  if (key.startsWith("garden:rendition:")) return "rendition";
  if (key.startsWith("garden:merge:")) return "merge";
  return null;
}

/**
 * The other page as the gardener's comment names it: a rendition's doc by its title (`[[Title]]`, or `"Title"` when
 * the title cannot be a link), a merge's other page by its id ("(page pge_...)"). Null when the words say neither.
 */
export function namedIn(what: GardenPair, body: string): { title: string } | { id: string } | null {
  if (what === "rendition") {
    const m = /^The gardener thinks this file is .+? of (?:\[\[(.+?)\]\]|"(.+?)"): they answer to one name/s.exec(body);
    const title = m?.[1] ?? m?.[2];
    return title ? { title } : null;
  }
  const m = /\(page ([A-Za-z0-9_-]{1,64})\)/.exec(body);
  return m ? { id: m[1]! } : null;
}

/** The one line a list shows for the suggestion: the comment's first sentence, without the page id it names, a `[[link]]` as its title. */
export function pairReason(body: string): string {
  const first = body.split(/(?<=\.)\s/)[0] ?? body;
  return first.replace(/\s*\(page [A-Za-z0-9_-]{1,64}\)/, "").replace(/\[\[([^\]]+)\]\]/g, "$1").slice(0, 240);
}
