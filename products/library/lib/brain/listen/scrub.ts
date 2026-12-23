/**
 * Library keeps only what Arctic still holds. Before a new push is filed, and whatever the switches say,
 * every line the brain filed that the push no longer carries is purged from every version, proposal and
 * index entry of the page (reason `source-redacted`). Only a line that first appeared in a version of the
 * brain's (`brainLines`), or that its own last text holds: a person's line stays. What a briefing or an
 * overview copied goes with it, by its citation.
 */
import { and, asc, eq, inArray, isNotNull, isNull, like, ne, or } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { brainCallPages, pageProposals, pages, proposalChanges, proposals, versions, type BrainCallPayload } from "@/lib/db/schema";
import { notifyProposals } from "@/lib/proposals/live";
import { markdownToDoc } from "@/lib/doc/codec";
import { markdownHolds, PURGED, purgeAsSystem, purgeText, type SystemPurgeReason } from "@/lib/write/purge";
import { label, sentence } from "../brief/render";
import { OVERVIEW_KEY } from "../page/key";
import { brainAgentIds, namedIdentity, wroteAsBrain } from "../identity";
import { beginRun, finishRun, recordItem, type Run } from "../runs";
import { brainsOwn, fromBrainProposals, type FromProposals } from "../whose";
import { arcticUnits, renderCall } from "./render";

/** A line's text after its list marker: what a briefing's line about one call is, whatever list it sits in. */
const lineBody = (raw: string) => raw.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim();
/** A line with markdown's backslash escapes read, as purge.ts reads them: what a person saved through the editor says. */
const unescape = (raw: string) => raw.replace(/\\([!-/:-@[-`{-~])/g, "$1");
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * By a link to `/p/<page id>`: the id's characters first, then escape-aware (`markdownHolds`). Only a line
 * with no `/p/` link at all is read for the unlinked "title, vN" citation, anchored where a citation
 * starts, so another call's title that merely ends the same way never matches.
 */
function citerOf(call: { pageId: string; title: string | null }, versions?: readonly number[]): (raw: string) => boolean {
  const core = call.pageId.slice(call.pageId.indexOf("_") + 1);
  // With `versions`, only a citation of one of those versions (a briefing's line resting on an overview line purged).
  const v = versions ? `(?:${versions.join("|")})(?!\\d)` : "\\d+";
  const unlinked = call.title?.trim() ? new RegExp(`(?:^|\\[)${escapeRegExp(label(call.title))}, v${v}`) : null;
  return (raw) => {
    if (raw.includes(core)) return versions ? versions.some((n) => markdownHolds(raw, `/p/${call.pageId}/cited?v=${n})`) || markdownHolds(raw, `/p/${call.pageId}?v=${n})`)) : markdownHolds(raw, `/p/${call.pageId}`);
    const read = unescape(raw);
    return !!unlinked && !read.includes("/p/") && unlinked.test(lineBody(read));
  };
}

/**
 * The agent named now purges, and a line is the brain's when `wroteAsBrain` says so: the agent named now,
 * or one named before in one of the brain's runs. So naming another agent never leaves the earlier one's
 * copies behind, and never takes what that agent wrote afterwards for its own person.
 */
export interface BrainHands {
  actorId: string;
  ids: ReadonlySet<string>;
}

/**
 * A version a person made by accepting a proposal is under no session of its own, so it takes the
 * proposal's.
 */
export async function versionSessions(db: Db, pageId: string, all: ReadonlyArray<{ number: number; mcpSessionId: string | null }>): Promise<Map<number, string | null>> {
  const accepted = await db
    .select({ version: proposalChanges.appliedVersion, session: proposals.mcpSessionId })
    .from(proposalChanges)
    .innerJoin(proposals, eq(proposals.id, proposalChanges.proposalId))
    .where(and(eq(proposals.pageId, pageId), isNotNull(proposalChanges.appliedVersion)));
  const of = new Map(accepted.map((a) => [a.version!, a.session]));
  return new Map(all.map((v) => [v.number, v.mcpSessionId ?? of.get(v.number) ?? null]));
}

/**
 * A line is the brain's when the first version holding it was the brain's; a line a person wrote first
 * stays theirs whichever later version carries it. With `from` (the page's versions that came of the
 * brain's proposals), a version the agent shares with a person is read for whose its new lines are:
 * - a cut of an editing session: what is new in it a person typed;
 * - a version accepted from the brain's proposal with a person's edit: the passages it proposed are the
 * brain's, the reviewer's words are not. Where the proposal's text is gone, every new line counts as the
 * brain's;
 * - any other shared version counts as the brain's.
 */
export function brainLines(
  all: ReadonlyArray<{ number: number; markdown: string | null; authorIds: string[]; channel?: string }>,
  sessions: ReadonlyMap<number, string | null>,
  brain: BrainHands,
  read: (markdown: string) => string[],
  from?: FromProposals,
): Map<string, number[]> {
  const brains = new Set<string>();
  const holders = new Map<string, number[]>();
  for (const v of [...all].sort((a, b) => a.number - b.number)) {
    const session = sessions.get(v.number);
    // Whose a line new in this version is: the brain's, a person's, or (a proposal accepted with an edit) by its text.
    let whose: (line: string) => boolean = () => v.authorIds.some((a) => wroteAsBrain(brain, a, session));
    if (from && !brainsOwn(v, from, brain, session) && v.authorIds.some((a) => !wroteAsBrain(brain, a, session))) {
      const proposed = from.edited.get(v.number);
      if (typeof proposed === "string") {
        const passages = new Set(read(proposed));
        whose = (line) => passages.has(line);
      } else if (proposed === undefined && v.channel === "editor") whose = () => false;
    }
    for (const line of read(v.markdown ?? "")) {
      if (!holders.has(line) && whose(line)) brains.add(line);
      holders.set(line, [...(holders.get(line) ?? []), v.number]);
    }
  }
  return new Map([...brains].map((line) => [line, holders.get(line)!]));
}

/** The brain's pages that copy from calls: its briefings (B4), and its overview pages. */
const COPIES = {
  briefings: { pages: like(pages.key, "briefings/%"), proposed: like(pageProposals.pageKey, "briefings/%") },
  overview: { pages: eq(pages.key, OVERVIEW_KEY), proposed: eq(pageProposals.pageKey, OVERVIEW_KEY) },
} as const;

/**
 * Removes each whole line the brain wrote in these spaces' briefings that cites this call's page. With
 * `holding`, only one that also holds one of those texts (a redaction). A line a person wrote stays, even
 * one that links the call. A briefing that holds no such line is not touched: no purge, no new epoch, its
 * pins kept. The brain's open proposals there that cite the call are withdrawn and their text dropped, so
 * accepting one can never bring it back.
 */
export function purgeFromBriefings(
  db: Db,
  run: Run,
  brain: BrainHands,
  organisationId: string,
  spaceIds: string[],
  call: { pageId: string; title: string | null },
  reason: SystemPurgeReason,
  holding?: string[],
): Promise<number> {
  return purgeCiting(db, run, brain, organisationId, spaceIds, call, reason, { holding, from: "briefings" });
}

interface CitingOptions {
  holding?: string[];
  from: keyof typeof COPIES;
  /** Only lines citing one of these versions of the page `call` names. */
  versions?: readonly number[];
  /** Filled with each page a line went from, and the versions that held it. */
  purged?: Map<string, Set<number>>;
}

async function purgeCiting(db: Db, run: Run, brain: BrainHands, organisationId: string, spaceIds: string[], call: { pageId: string; title: string | null }, reason: SystemPurgeReason, opts: CitingOptions): Promise<number> {
  const { holding, from } = opts;
  if (!spaceIds.length || !brain.ids.size) return 0;
  const { actorId } = brain;
  const byBrain = (t: typeof proposals | typeof pageProposals) => or(eq(t.proposerId, actorId), and(inArray(t.proposerId, [...brain.ids]), like(t.mcpSessionId, "brn\\_%")));
  const cites = citerOf(call, opts.versions);
  const counts = (raw: string) => {
    const body = lineBody(raw);
    return body.length >= 3 && !body.includes(PURGED) && cites(raw) && (!holding || holding.some((h) => markdownHolds(raw, h)));
  };
  const inSpaces = inArray(pages.spaceId, [...new Set(spaceIds)]);
  const briefings = await db
    .select({ id: pages.id, spaceId: pages.spaceId })
    .from(pages)
    .where(and(eq(pages.organisationId, organisationId), inSpaces, COPIES[from].pages, isNull(pages.trashedAt), ne(pages.id, call.pageId)));
  // First, the brain's briefings still waiting for a person (a proposed page, or a suggestion on a briefing), read
  // before the lines go: purging a page's line also rewrites the proposals on it, and a withdrawn one keeps nothing.
  let taken = 0;
  const citing = (md: string | null) => !!md && md.split("\n").some(counts);
  const proposed = await db
    .select({ id: pageProposals.id, spaceId: pageProposals.spaceId, markdown: pageProposals.markdown })
    .from(pageProposals)
    .where(and(eq(pageProposals.organisationId, organisationId), inArray(pageProposals.spaceId, [...new Set(spaceIds)]), COPIES[from].proposed, eq(pageProposals.status, "open"), byBrain(pageProposals)));
  for (const pp of proposed.filter((p) => citing(p.markdown))) {
    const done = await db
      .update(pageProposals)
      .set({ status: "withdrawn", markdown: null, decidedBy: actorId, decidedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(pageProposals.id, pp.id), eq(pageProposals.status, "open")))
      .returning({ id: pageProposals.id });
    if (!done.length) continue;
    taken++;
    await recordItem(db, run, { kind: "purge", spaceId: pp.spaceId, proposalId: pp.id });
  }
  const pageIds = briefings.map((b) => b.id);
  const suggested = pageIds.length
    ? await db
        .select({ id: proposals.id, pageId: proposals.pageId, markdown: proposals.markdown })
        .from(proposals)
        .where(and(eq(proposals.organisationId, organisationId), inArray(proposals.pageId, pageIds), eq(proposals.status, "open"), byBrain(proposals)))
    : [];
  for (const sg of suggested.filter((x) => citing(x.markdown))) {
    const withdrawn = await db.transaction(async (tx) => {
      const done = await tx
        .update(proposals)
        .set({ status: "withdrawn", markdown: null, textRemovedAt: new Date(), decidedBy: actorId, decidedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(proposals.id, sg.id), eq(proposals.status, "open")))
        .returning({ id: proposals.id });
      if (!done.length) return false;
      // Its changes hold the same text: dropped with it.
      await tx.update(proposalChanges).set({ baseMarkdown: null, proposedMarkdown: null, preview: null }).where(eq(proposalChanges.proposalId, sg.id));
      await notifyProposals(tx, sg.pageId);
      return true;
    });
    if (!withdrawn) continue;
    taken++;
    await recordItem(db, run, { kind: "purge", spaceId: briefings.find((b) => b.id === sg.pageId)!.spaceId, pageId: sg.pageId, proposalId: sg.id });
  }
  // Proposals in any other state keep their text for people to read back, so a line that was only ever
  // proposed lives nowhere else. Each of the brain's that cites the call keeps its state and loses its text.
  if (pageIds.length) {
    const closed = await db
      .select({ id: proposals.id, pageId: proposals.pageId, markdown: proposals.markdown })
      .from(proposals)
      .where(and(eq(proposals.organisationId, organisationId), inArray(proposals.pageId, pageIds), ne(proposals.status, "open"), byBrain(proposals)));
    for (const pr of closed) {
      const changes = await db.select({ base: proposalChanges.baseMarkdown, proposed: proposalChanges.proposedMarkdown }).from(proposalChanges).where(eq(proposalChanges.proposalId, pr.id));
      if (!citing(pr.markdown) && !changes.some((c) => citing(c.base) || citing(c.proposed))) continue;
      await db.transaction(async (tx) => {
        await tx.update(proposals).set({ markdown: null, textRemovedAt: new Date(), updatedAt: new Date() }).where(eq(proposals.id, pr.id));
        await tx.update(proposalChanges).set({ baseMarkdown: null, proposedMarkdown: null, preview: null }).where(eq(proposalChanges.proposalId, pr.id));
      });
      taken++;
      await recordItem(db, run, { kind: "purge", spaceId: briefings.find((b) => b.id === pr.pageId)!.spaceId, pageId: pr.pageId, proposalId: pr.id });
    }
  }
  if (from === "overview") {
    const pagesProposed = await db
      .select({ id: pageProposals.id, spaceId: pageProposals.spaceId, markdown: pageProposals.markdown })
      .from(pageProposals)
      .where(and(eq(pageProposals.organisationId, organisationId), inArray(pageProposals.spaceId, [...new Set(spaceIds)]), COPIES.overview.proposed, ne(pageProposals.status, "open"), byBrain(pageProposals)));
    for (const pp of pagesProposed.filter((p) => citing(p.markdown))) {
      await db.update(pageProposals).set({ markdown: null, updatedAt: new Date() }).where(eq(pageProposals.id, pp.id));
      taken++;
      await recordItem(db, run, { kind: "purge", spaceId: pp.spaceId, proposalId: pp.id });
    }
  }
  for (const page of briefings) {
    const all = await db.select({ number: versions.number, markdown: versions.markdown, authorIds: versions.authorIds, mcpSessionId: versions.mcpSessionId }).from(versions).where(eq(versions.pageId, page.id)).orderBy(asc(versions.number));
    const sessions = await versionSessions(db, page.id, all);
    // Each citing line the brain first wrote, and the versions that hold it as written.
    const brains = brainLines(all, sessions, brain, (md) => md.split("\n").filter(counts).map(lineBody));
    if (brains.size) {
      for (const [body, numbers] of brains) {
        const written = await purgeAsSystem({ actorId, organisationId, pageId: page.id, text: body, versions: numbers, reason });
        // The live doc holds the line as it reads (a link's text, without its markup): it goes from there too.
        const read = markdownToDoc(body).textContent.trim();
        if (read.length >= 3 && read !== body) await purgeAsSystem({ actorId, organisationId, pageId: page.id, text: read, versions: numbers, reason });
        if (written.ok) taken++;
        if (opts.purged) opts.purged.set(page.id, new Set([...(opts.purged.get(page.id) ?? []), ...numbers]));
      }
      await recordItem(db, run, { kind: "purge", spaceId: page.spaceId, pageId: page.id });
    }
  }

  return taken;
}

/**
 * `purgeFromBriefings`' rule, by citation and never by the words. For a redaction every citing line goes,
 * since an overview says the call in other words and which line rested on the redacted one cannot be told.
 * Then the brain's briefing lines that cite a version of the overview that held one go too. The next run
 * writes again from the call as Arctic keeps it.
 */
export async function purgeFromOverviews(db: Db, run: Run, brain: BrainHands, organisationId: string, spaceIds: string[], call: { pageId: string; title: string | null }, reason: SystemPurgeReason): Promise<number> {
  const purged = new Map<string, Set<number>>();
  let taken = await purgeCiting(db, run, brain, organisationId, spaceIds, call, reason, { from: "overview", purged });
  for (const [overviewId, held] of purged) {
    const [o] = await db.select({ title: pages.title, spaceId: pages.spaceId }).from(pages).where(eq(pages.id, overviewId));
    if (!o) continue;
    taken += await purgeCiting(db, run, brain, organisationId, [o.spaceId], { pageId: overviewId, title: o.title }, reason, { from: "briefings", versions: [...held] });
  }
  return taken;
}

/** Once the call is forgotten, accepting one of these must not bring it back. */
export async function withdrawFromCallPage(db: Db, run: Run, brain: BrainHands, organisationId: string, at: { pageId: string; spaceId: string }): Promise<number> {
  const waiting = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(and(eq(proposals.organisationId, organisationId), eq(proposals.pageId, at.pageId), eq(proposals.status, "open"), or(eq(proposals.proposerId, brain.actorId), and(inArray(proposals.proposerId, [...brain.ids, brain.actorId]), like(proposals.mcpSessionId, "brn\\_%")))));
  let taken = 0;
  for (const sg of waiting) {
    const withdrawn = await db.transaction(async (tx) => {
      const done = await tx
        .update(proposals)
        .set({ status: "withdrawn", markdown: null, textRemovedAt: new Date(), decidedBy: brain.actorId, decidedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(proposals.id, sg.id), eq(proposals.status, "open")))
        .returning({ id: proposals.id });
      if (!done.length) return false;
      await tx.update(proposalChanges).set({ baseMarkdown: null, proposedMarkdown: null, preview: null }).where(eq(proposalChanges.proposalId, sg.id));
      await notifyProposals(tx, at.pageId);
      return true;
    });
    if (!withdrawn) continue;
    taken++;
    await recordItem(db, run, { kind: "purge", spaceId: at.spaceId, pageId: at.pageId, proposalId: sg.id });
  }
  return taken;
}

/** The page a proposed page became once a person accepted it, if it still exists. */
export async function acceptedPage(db: Db, proposalId: string | null): Promise<string | null> {
  if (!proposalId) return null;
  const [row] = await db.select({ pageId: pageProposals.pageId }).from(pageProposals).where(eq(pageProposals.id, proposalId));
  if (!row?.pageId) return null;
  const [page] = await db.select({ id: pages.id }).from(pages).where(eq(pages.id, row.pageId));
  return page?.id ?? null;
}

/** Purges what the new push no longer carries from every page the call was filed on. Answers how many lines it took. */
export async function scrubFiled(db: Db, organisationId: string, meetingId: string, payload: BrainCallPayload, hash: string): Promise<number> {
  const rows = await db.select().from(brainCallPages).where(and(eq(brainCallPages.organisationId, organisationId), eq(brainCallPages.meetingId, meetingId)));
  if (!rows.length) return 0;
  const identity = await namedIdentity(db, organisationId);
  if (!identity) return 0;
  // Placement is not part of what Arctic wrote (the front matter and our own lines are never units), so any will do.
  const keep = new Set(arcticUnits(renderCall(meetingId, payload, { company: { id: "company", name: "company" }, deal: null })));
  let taken = 0;
  const run = await beginRun(db, { organisationId, capability: "listen", slot: `${meetingId}:${hash}:scrub`, actorId: identity.userId, cap: 10_000 });
  if (!run) return 0;
  const brain: BrainHands = { actorId: identity.userId, ids: await brainAgentIds(db, organisationId) };
  try {
    for (const row of rows) {
      const pageId = row.pageId ?? (await acceptedPage(db, row.pageProposalId));
      // What the brain last filed there that the new push no longer carries (0100), with the rest below.
      const remembered = row.filedMarkdown === null ? [] : arcticUnits(row.filedMarkdown).filter((u) => !keep.has(u));
      if (!pageId) {
        // No page holds it: a proposed page still waiting for a person. What Arctic took back leaves its text now, and
        // the remembered text, never waiting for the filing that follows (which may not run: call notes switched off).
        const here = and(eq(brainCallPages.organisationId, organisationId), eq(brainCallPages.meetingId, meetingId), eq(brainCallPages.spaceId, row.spaceId));
        if (remembered.length) await db.update(brainCallPages).set({ filedMarkdown: remembered.reduce(purgeText, row.filedMarkdown!) }).where(here);
        const [waiting] = row.pageProposalId ? await db.select({ id: pageProposals.id, markdown: pageProposals.markdown }).from(pageProposals).where(and(eq(pageProposals.id, row.pageProposalId), eq(pageProposals.status, "open"))) : [];
        const gone = waiting?.markdown ? [...new Set([...arcticUnits(waiting.markdown).filter((u) => !keep.has(u)), ...remembered])].filter((u) => markdownHolds(waiting.markdown!, u)) : [];
        if (gone.length) {
          await db.update(pageProposals).set({ markdown: gone.reduce(purgeText, waiting!.markdown!), updatedAt: new Date() }).where(and(eq(pageProposals.id, waiting!.id), eq(pageProposals.status, "open")));
          taken += gone.length;
          await recordItem(db, run, { kind: "purge", spaceId: row.spaceId, proposalId: waiting!.id });
        }
        continue;
      }
      const all = await db.select({ number: versions.number, markdown: versions.markdown, authorIds: versions.authorIds, mcpSessionId: versions.mcpSessionId, channel: versions.channel }).from(versions).where(eq(versions.pageId, pageId));
      if (!all.length) continue;
      // Every line the brain first wrote on the page (`brainLines`) that the new push no longer carries, whichever
      // version holds it: an original a person edited away before the brain's last version goes too. A person's line the
      // brain's last version carried (its merge, or its proposal a person accepted) is theirs, never Arctic's to take back.
      const brains = brainLines(all, await versionSessions(db, pageId, all), brain, arcticUnits, await fromBrainProposals(db, pageId, brain));
      const gone = [...new Set([...[...brains.keys()].filter((u) => !keep.has(u)), ...remembered])];
      for (const text of gone) {
        const purged = await purgeAsSystem({ actorId: identity.userId, organisationId, pageId, text, versions: all.map((v) => v.number), reason: "source-redacted" });
        if (!purged.ok) continue;
        taken++;
        await recordItem(db, run, { kind: "purge", spaceId: row.spaceId, pageId });
      }
      // And from a briefing, the line about this call that quoted what Arctic took back, and nothing else.
      if (gone.length) {
        const [titled] = await db.select({ title: pages.title }).from(pages).where(eq(pages.id, pageId));
        taken += await purgeFromBriefings(db, run, brain, organisationId, [row.spaceId], { pageId, title: titled?.title ?? null }, "source-redacted", gone.map(sentence).filter((t) => t.length >= 3));
        taken += await purgeFromOverviews(db, run, brain, organisationId, [row.spaceId], { pageId, title: titled?.title ?? null }, "source-redacted");
      }
    }
    await finishRun(db, run, "done");
  } catch (err) {
    await finishRun(db, run, "failed", "error");
    throw err;
  }
  return taken;
}
