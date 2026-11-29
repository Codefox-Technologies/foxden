/**
 * Every write answers with its links (hardening pass H18, "the MCP surface links as it writes"): `save_page`,
 * `edit_page` and `propose_edit` add `links` to their answer, for the text just written and under the caller's own
 * read rights, so an agent that never read the server's instructions still learns, from the result, what its page
 * links to and what it should link (AGENTS.md: anything the model must learn goes in the tool result).
 *
 * - `made`: the pages (and other products' records) this text links to, resolved by the write path's own rule
 *   (`resolveTitles`). `unresolved`: the `[[links]]` that name no page yet, each where it would be made. A link into a
 *   space the caller cannot read is in neither list, whether or not its page exists (lib/links/queries.ts'
 *   `unresolvedLinks` rule), and a page address they cannot open is left out.
 * - `unlinked_mentions`: known pages the text names as plain words, each with the exact link to write and its
 *   sentence (lib/links/mentions.ts finds them, by the gardener's rule for what is certain; lib/graph/suggestions.ts'
 *   `mentionTargets` says which pages may be named: the caller reads them, and so does every reader of the page
 *   written). Only in the blocks this write changed, so a person's earlier words are never relinked or reported.
 *   Linked in the same save with `link_mentions: true`, or by the space type's setting (0079): an AI write like any
 *   other, in the same version or proposal, so `revert_ai_session` undoes it with the rest.
 * - `unsure_mentions`: names the text uses that two or more known pages answer to (two pages with one title or alias
 *   in the space, say), each with the pages it could mean and the link that leads to each, for the writer to choose.
 *   Never linked by `link_mentions`; the same rules for who reads what as `unlinked_mentions`.
 * - `related`: where hybrid search is on, the pages nearest in meaning that the text does not link, among those a link
 *   from the page may name (lib/search/nearest-pages.ts), labelled as possibly related. No model is called on the
 *   write path: they come from the vectors the extractor made of an earlier version, which `related_from_version`
 *   names, and a page not read for meaning yet has none.
 * - `message`: one line saying what to do next, and why anything above was left out.
 *
 * What it costs the write: the mentions are looked for before any page lock is taken (`edit_page` links them under
 * its lock from what was found, with no query), in one transaction with a short `statement_timeout`; a write whose
 * mentions take longer goes on without them and says so. Bounded, since an agent pays for every token: at most
 * `MADE`, `UNRESOLVED`, `MENTIONS` and `RELATED` of each, with how many more. An agent identity is never shown a
 * sentence from a credential-flagged version, and is told nothing of mentions or related pages where the version
 * written or the one it is based on is flagged (§16.4: what is found there would be a read of it).
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Node } from "@tiptap/pm/model";
import { boolArg } from "@codefox/shared/mcp/tool-kit.ts";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { pageProposals, pages, proposals, spaces, versions } from "@/lib/db/schema";
import { mentionTargets } from "@/lib/graph/suggestions";
import { findMentions, linkFoundMentions, mentionText, readWrite, rewritable, type FoundMention, type MentionTarget, type WriteText } from "@/lib/links/mentions";
import { parseDocNode } from "@/lib/links/parse";
import { key as titleKey, resolveTitles } from "@/lib/links/write";
import { pagesNearInMeaning, RELATED_TIMEOUT_MS } from "@/lib/search/nearest-pages";
import { readableSpace } from "@/lib/spaces/access";
import { linkMentionsIn, type SpaceType } from "@/lib/spaces/types";
import type { McpCtx } from "./auth";
import { viewerOf } from "./answer";

export const MADE = 20;
export const UNRESOLVED = 10;
export const MENTIONS = 8;
export const RELATED = 3;

/** `save_page`'s and `edit_page`'s `link_mentions`. */
export const LINK_MENTIONS_PARAM = {
  type: "boolean",
  description:
    "true: link the known pages your text names as plain words (the answer's links.unlinked_mentions) in this same save, the first mention of each in each section you changed. " +
    "A paragraph it links is written out again and reads the same; the rest of the text is kept as sent. " +
    "false: never. Left out, the space's type decides (list_space_types' link_mentions).",
} as const;

/** What a write does with its unlinked mentions: say nothing of them, list them, or link them. */
export type MentionMode = "off" | "suggest" | "link";

/** `link_mentions` as sent: a refusal's sentence, or null. */
export const linkMentionsProblem = (v: unknown): string | null => boolArg(v, "link_mentions");

/** `link_mentions` where sent, for the request hash (lib/write/access.ts' `Asked`): what was asked, never what it resolved to. */
export const sentLinkMentions = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);

/** The caller's `link_mentions` where sent, else the space's type's setting (0079; a personal space suggests). */
export function mentionModeOf(arg: unknown, space: { type: Pick<SpaceType, "linkMentions"> | null }): MentionMode {
  const setting = linkMentionsIn(space);
  if (arg === true) return "link";
  if (arg === false) return setting === "off" ? "off" : "suggest";
  return setting === "on" ? "link" : setting;
}

/** Why a write's answer says nothing of its mentions, or linked none it found. */
type Withheld = "timeout" | "flagged" | "form";

/** A write's text once its mentions were looked for: what is written, what it linked, and what it left. */
export interface Prepared {
  mode: MentionMode;
  spaceId: string;
  /** What is written, and its doc (read once). */
  markdown: string;
  doc: Node;
  found: FoundMention[];
  linked: FoundMention[];
  /** Names more than one known page answers to, with the pages each could mean (`choices`): never linked here. */
  unsure: FoundMention[];
  /** The pages the text may name, for the answer to a retry (null: not looked for). */
  targets: MentionTarget[] | null;
  /** The text the write is based on, for a retry's answer too. */
  before: string | null;
  withheld?: Withheld;
  /** No sentence, mention or related page for an agent: the base version is credential-flagged. */
  agentBlind?: boolean;
}

/** The version a write is based on: its text, and whether it is credential-flagged. Null for none. */
export async function baseOf(pageId: string, number: number | null, db: DbOrTx = getDb()): Promise<{ markdown: string; flagged: boolean } | null> {
  if (number === null) return null;
  const [v] = await db.select({ markdown: versions.markdown, flagged: versions.credentialFlagged }).from(versions).where(and(eq(versions.pageId, pageId), eq(versions.number, number)));
  return v && v.markdown !== null ? { markdown: v.markdown, flagged: v.flagged } : null;
}

/** The latest version of a page, as `baseOf` answers it, with its number. Null for a page with none. */
export async function latestBaseOf(pageId: string): Promise<{ number: number; markdown: string; flagged: boolean } | null> {
  const [v] = await getDb()
    .select({ number: versions.number, markdown: versions.markdown, flagged: versions.credentialFlagged })
    .from(versions)
    .where(eq(versions.pageId, pageId))
    .orderBy(desc(versions.number))
    .limit(1);
  return v && v.markdown !== null ? { number: v.number, markdown: v.markdown, flagged: v.flagged } : null;
}

/** Whether the caller is an agent identity writing over a credential-flagged base: told nothing of mentions or meaning. */
export const blindFor = (ctx: McpCtx, baseFlagged: boolean): boolean => baseFlagged && ctx.user.kind === "agent";

/**
 * Before the write, outside any page lock: the known pages the write's changed text may name (null when looking took
 * too long), or none to look for (`mode` off, or an agent over a flagged base).
 */
export async function targetsFor(ctx: McpCtx, w: { spaceId: string; pageId: string | null; title: string | null; text: WriteText }, mode: MentionMode, blind: boolean): Promise<MentionTarget[] | null> {
  if (mode === "off" || blind) return [];
  return mentionTargets(getDb(), viewerOf(ctx), { text: mentionText(w.text), spaceId: w.spaceId, pageId: w.pageId, title: w.title }, { unsure: true });
}

/** The mentions found, split into those to link and the names more than one page answers to. */
const split = (found: FoundMention[]) => ({ found: found.filter((m) => !m.choices), unsure: found.filter((m) => m.choices) });

/**
 * Pure, so it may run under a page lock: the write's mentions found from `targets`, and linked where `mode` links, the
 * codec gives back every block it does not link byte for byte (`rewritable`), and the linked text reads back as the
 * linked doc (lib/links/mentions.ts' `writeBack`).
 */
export function applyMentions(w: { mode: MentionMode; spaceId: string; text: WriteText; before: string | null; targets: MentionTarget[] | null; blind: boolean }): Prepared {
  const plain: Prepared = { mode: w.mode, spaceId: w.spaceId, markdown: w.text.markdown, doc: w.text.doc, found: [], linked: [], unsure: [], targets: w.targets, before: w.before };
  if (w.blind) return { ...plain, agentBlind: true, withheld: w.mode === "off" ? undefined : "flagged" };
  if (w.mode === "off") return plain;
  if (w.targets === null) return { ...plain, withheld: "timeout" };
  if (!w.targets.length) return plain;
  if (w.mode === "link") {
    const { found, unsure } = split(findMentions(w.text, w.targets));
    if (!found.length) return { ...plain, unsure };
    // Linked only where the codec gives back every block it does not link, and what it writes reads back as the linked doc.
    const done = rewritable(w.text) ? linkFoundMentions(w.text, w.targets) : null;
    return done ? { ...plain, markdown: done.markdown, doc: done.doc, linked: done.linked, unsure } : { ...plain, found, unsure, withheld: "form" };
  }
  return { ...plain, ...split(findMentions(w.text, w.targets)) };
}

/** Both steps, for a write that holds no lock while it is prepared (`save_page`, `propose_edit`). */
export async function prepareMentions(
  ctx: McpCtx,
  w: { spaceId: string; pageId: string | null; title: string | null; markdown: string; before: { markdown: string; flagged: boolean } | null },
  mode: MentionMode,
): Promise<Prepared> {
  const text = readWrite(w.markdown, w.before?.markdown ?? null);
  const blind = blindFor(ctx, w.before?.flagged ?? false);
  const targets = await targetsFor(ctx, { ...w, text }, mode, blind);
  return applyMentions({ mode, spaceId: w.spaceId, text, before: w.before?.markdown ?? null, targets, blind });
}


/**
 * A retry answered from the first call's receipt: its links are the text that call wrote (`stored`), never the text
 * this call would write today. Nothing is said to have been linked now.
 */
export function replayed(p: Prepared, stored: string): Prepared {
  const text = readWrite(stored, p.before);
  const { found, unsure } = split(p.mode === "off" || p.agentBlind || !p.targets ? [] : findMentions(text, p.targets));
  return { ...p, markdown: stored, doc: text.doc, found, unsure, linked: [], withheld: p.withheld === "form" ? undefined : p.withheld };
}

/** What a write kept, for a retry's answer: a version's text, a proposal's, or a proposed page's. */
export async function storedText(r: { pageId: string | null; version?: number | null; proposalId?: string | null; proposedPage?: boolean }): Promise<string | null> {
  const db = getDb();
  if (r.proposalId && r.proposedPage) return (await db.select({ markdown: pageProposals.markdown }).from(pageProposals).where(eq(pageProposals.id, r.proposalId)))[0]?.markdown ?? null;
  if (r.proposalId) return (await db.select({ markdown: proposals.markdown }).from(proposals).where(eq(proposals.id, r.proposalId)))[0]?.markdown ?? null;
  if (r.pageId && typeof r.version === "number") {
    return (await db.select({ markdown: versions.markdown }).from(versions).where(and(eq(versions.pageId, r.pageId), eq(versions.number, r.version))))[0]?.markdown ?? null;
  }
  return null;
}

/** `p`, or for a write answered from an earlier call's receipt (`replayed`), the links of the text that call kept. */
export async function answeredFrom(p: Prepared, r: { replayed?: boolean; pageId: string | null; version?: number | null; proposalId?: string | null }, proposedPage = false): Promise<Prepared> {
  if (!r.replayed) return p;
  const stored = await storedText({ ...r, proposedPage });
  return stored === null ? p : replayed(p, stored);
}

type Made = { page_id: string; title: string; space?: string } | { record: string };

/** What the text links to, and the links that name no page yet, as far as the caller reads. */
async function linksOf(db: DbOrTx, ctx: McpCtx, spaceId: string, selfId: string | null, doc: Node) {
  const viewer = viewerOf(ctx);
  const links = parseDocNode(doc).links.filter((l) => l.path === null);
  const slugs = [...new Set(links.flatMap((l) => (l.space && !l.record ? [l.space] : [])))];
  const readable = slugs.length
    ? new Map(
        (await db.select({ id: spaces.id, slug: spaces.slug }).from(spaces).where(and(inArray(spaces.slug, slugs), readableSpace(viewer)))).map((s) => [s.slug, s.id]),
      )
    : new Map<string, string>();
  const titled = links.flatMap((l) => {
    if (l.title === null || l.record) return [];
    const to = l.space === null ? spaceId : readable.get(l.space);
    return to ? [{ link: l, spaceId: to }] : [];
  });
  const resolved = await resolveTitles(db, viewer.organisationId, titled.map((t) => ({ spaceId: t.spaceId, title: t.link.title! })));
  const ids = [...new Set([...titled.flatMap((t) => resolved.get(titleKey(t.spaceId, t.link.title!)) ?? []), ...links.flatMap((l) => (l.pageId ? [l.pageId] : []))])];
  const found = new Map(
    ids.length
      ? (
          await db
            .select({ id: pages.id, title: pages.title, spaceId: pages.spaceId, slug: spaces.slug })
            .from(pages)
            .innerJoin(spaces, eq(spaces.id, pages.spaceId))
            .where(and(inArray(pages.id, ids), eq(pages.organisationId, viewer.organisationId), isNull(pages.trashedAt), readableSpace(viewer)))
        ).map((p) => [p.id, p])
      : [],
  );

  const made: Made[] = [];
  const unresolved: Array<{ title: string; space?: string }> = [];
  const seen = new Set<string>();
  const once = (k: string) => !seen.has(k) && !!seen.add(k);
  for (const l of links) {
    if (l.record) {
      if (once(`r:${l.target}`)) made.push({ record: l.target });
      continue;
    }
    const at = l.pageId ? null : l.space === null ? spaceId : (readable.get(l.space) ?? null);
    const id = l.pageId ?? (at && l.title !== null ? (resolved.get(titleKey(at, l.title)) ?? null) : null);
    const page = id ? found.get(id) : undefined;
    if (page) {
      if (page.id !== selfId && once(`p:${page.id}`)) made.push({ page_id: page.id, title: page.title, ...(page.spaceId !== spaceId ? { space: page.slug } : {}) });
    } else if (at && l.title !== null && once(`u:${at}\n${l.title.toLowerCase()}`)) {
      unresolved.push({ title: l.title, ...(l.space ? { space: l.space } : {}) });
    }
  }
  return { made, unresolved };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const WITHHELD: Record<Withheld, string> = {
  timeout: "Library did not look for known pages it names without a link this time (it took too long), so none are listed or linked.",
  flagged: "The version it is based on holds a credential-shaped value, so an agent identity is told nothing of the known pages it names or pages near it in meaning.",
  form: "link_mentions linked nothing: Library could not link in this text without changing more of it than the links, so it was left as sent. Write each unlinked mention as its link yourself.",
};

/**
 * After the write: the `links` answer for the text written (`p.markdown`) in the page `pageId` (null for a proposed
 * page, which has no page yet). `flagged`: the version or proposal holds a credential-shaped value, so an agent identity
 * is shown no sentence from it and no page near it in meaning.
 */
export async function linksAnswer(ctx: McpCtx, p: Prepared, w: { pageId: string | null; flagged: boolean }, db: DbOrTx = getDb()): Promise<Record<string, unknown>> {
  const { made, unresolved } = await linksOf(db, ctx, p.spaceId, w.pageId, p.doc);
  const agent = ctx.user.kind === "agent";
  const hide = w.flagged && agent;
  const out: Record<string, unknown> = { made: made.slice(0, MADE) };
  if (made.length > MADE) out.made_more = made.length - MADE;
  out.unresolved = unresolved.slice(0, UNRESOLVED);
  if (unresolved.length > UNRESOLVED) out.unresolved_more = unresolved.length - UNRESOLVED;
  if (p.linked.length) out.linked = p.linked.map((m) => ({ page_id: m.target.id, title: m.target.title, link: m.link }));
  const speaks = p.mode !== "off" && !p.agentBlind;
  if (speaks && p.withheld !== "timeout") {
    out.unlinked_mentions = p.found.slice(0, MENTIONS).map((m) => ({ page_id: m.target.id, title: m.target.title, link: m.link, ...(hide ? {} : { sentence: m.sentence }) }));
    if (p.found.length > MENTIONS) out.unlinked_mentions_more = p.found.length - MENTIONS;
    if (p.unsure.length) {
      out.unsure_mentions = p.unsure.slice(0, MENTIONS).map((m) => ({
        text: m.text,
        ...(hide ? {} : { sentence: m.sentence }),
        choices: m.choices!.map((c) => ({ page_id: c.id, title: c.title, link: c.link, ...(c.spaceSlug ? { space: c.spaceSlug } : {}) })),
      }));
      if (p.unsure.length > MENTIONS) out.unsure_mentions_more = p.unsure.length - MENTIONS;
    }
  }
  let pending = false;
  let slow = false;
  if (speaks && w.pageId && !(agent && w.flagged)) {
    const linked = made.flatMap((m) => ("page_id" in m ? [m.page_id] : []));
    // A budget of its own (lib/search/nearest-pages.ts): out of time, the answer goes without `related` and says so.
    const near = await pagesNearInMeaning(db, viewerOf(ctx), w.pageId, { exclude: linked, limit: RELATED, withoutFlagged: agent, linkFrom: p.spaceId, timeoutMs: RELATED_TIMEOUT_MS });
    if (near?.timedOut) slow = true;
    else if (near && near.version !== null) {
      out.related = near.pages.map((n) => ({ page_id: n.id, title: n.title, ...(n.space.id !== p.spaceId ? { space: n.space.slug } : {}), why: n.snippet }));
      out.related_from_version = near.version;
    } else if (near) pending = true;
  }

  const said = [
    p.linked.length ? `Linked ${plural(p.linked.length, "known page", "known pages")} it named: ${p.linked.map((m) => m.link).join(", ")}.` : null,
    p.found.length && speaks
      ? `${plural(p.found.length, "known page is", "known pages are")} named without a link: write each as its link (edit_page), or save again with link_mentions true.`
      : null,
    p.unsure.length && speaks
      ? `${plural(p.unsure.length, "name it uses could", "names it uses could")} mean more than one known page (unsure_mentions): if you meant one, write the link given for it.`
      : null,
    p.withheld ? WITHHELD[p.withheld] : null,
    unresolved.length ? `${plural(unresolved.length, "link names", "links name")} no page yet: write ${unresolved.length === 1 ? "it" : "them"}, or fix the link.` : null,
    !made.length && !p.found.length && !p.linked.length ? "It links no page: link each page it refers to as [[Title]] ([[space-slug:Title]] in another space)." : null,
    Array.isArray(out.related) && out.related.length ? "related lists pages near in meaning that it does not link: possibly related, so read one before linking it." : null,
    pending ? "Pages near in meaning come once Library has read this page for meaning, soon after it is saved." : null,
    slow ? "Library did not look for pages near in meaning this time (it took too long), so none are listed." : null,
  ].filter(Boolean);
  out.message = said.length ? said.join(" ") : `It links ${plural(made.length, "page", "pages")}, and names no known page without a link.`;
  return out;
}
