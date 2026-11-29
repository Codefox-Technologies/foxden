/**
 * The gardener's health note (B3): one per space, never a new page each run.
 *
 * - **Sent once per period** to each person who manages the space, as an inbox notice (`brain.health`, keyed by the
 *   space and the period, so a retried run tells nobody twice): what the gardener did, what waits for a person, and
 *   what is still to tidy. The counts are lint's for that person (lib/pages/lint.ts), over what they can read, never
 *   the identity's, so a note says nothing about a page or a link its reader cannot open (§7.5).
 * - **Read where the space is**: the Checks view and `lint` over MCP answer `gardenNote`, the space's last run (what it
 *   made, what waits, what was accepted or turned down) and when it tends next, beside the reader's own lint.
 *
 * Kept as the run log keeps everything (lib/brain/runs.ts: the run, its items, the organisation's days), so there is
 * no table and no page of its own to fill the space. No AI.
 */
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { brainRuns, spaceMembers, spaces, users } from "@/lib/db/schema";
import { addDays, zonedInstant } from "@/lib/notifications/digest";
import { organisationDefaults } from "@/lib/notifications/defaults";
import { notify } from "@/lib/notifications/notify";
import { LINT_CHECKS, lintSpace, type LintCheck } from "@/lib/pages/lint";
import type { SpaceView, Viewer } from "@/lib/spaces/access";
import type { Run } from "../runs";
import { orgSwitch, whyOff, type OffReason } from "../settings";
import { gardenOptions } from "./options";
import { gardenPeriod, gardenSlot } from "./schedule";
import { gardenerComment } from "@/lib/waiting/garden";

/** What one run did, for its note. */
export interface Tended {
  /** Links written with an old name, pointed at the page's title. */
  renamed: number;
  /** Mentions of a page nothing linked to, made links. */
  mentions: number;
  /** Pages brought in line with the newer pages that link to them (AI). */
  caughtUp: number;
  /** Links to a page nearest by meaning, suggested for a person to accept. */
  related: number;
  /** Files suggested, in a comment, to be marked as a doc's other format. */
  marks: number;
  /** Docs with one title suggested, in a comment, to be merged. */
  merges: number;
  /** Fixes held back while the space's most suggestions wait. */
  held: number;
  /** Pages behind newer ones that AI did not check (AI off, or its checks switched off). */
  behindUnchecked: number;
  /** The space's type lets AI only read, so nothing was fixed. */
  readOnly: boolean;
  aiOff: boolean;
}

export const NOTE_KIND = "brain.health";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Each check's words in a sentence, for a count. */
export const CHECK_WORDS: Record<LintCheck, (n: number) => string> = {
  orphans: (n) => plural(n, "page nothing links to", "pages nothing links to"),
  unresolved_links: (n) => plural(n, "link to a page not written yet", "links to pages not written yet"),
  stale: (n) => plural(n, "stale page", "stale pages"),
  duplicate_names: (n) => plural(n, "name two pages answer to", "names two pages answer to"),
  no_sources: (n) => plural(n, "page with no sources", "pages with no sources"),
  supersedes: (n) => plural(n, "supersedes chain that forks or loops", "supersedes chains that fork or loop"),
  backlinks_changed: (n) => plural(n, "page behind the pages that link to it", "pages behind the pages that link to them"),
};

/** The gardener's proposals in this space, by what became of them, over the run log's days (what `openMax` holds to). */
export async function gardenSuggestions(db: DbOrTx, organisationId: string, spaceId: string): Promise<{ waiting: number; accepted: number; rejected: number }> {
  const [r] = (await db.execute(sql`
    SELECT count(DISTINCT p.id) FILTER (WHERE p.status = 'open')::int AS waiting,
           count(DISTINCT p.id) FILTER (WHERE p.status IN ('accepted','partly-accepted'))::int AS accepted,
           count(DISTINCT p.id) FILTER (WHERE p.status = 'rejected')::int AS rejected
      FROM brain_items i
      JOIN brain_runs r ON r.id = i.run_id AND r.capability = 'garden'
      JOIN proposals p ON p.id = i.proposal_id
     WHERE i.organisation_id = ${organisationId} AND i.space_id = ${spaceId} AND i.kind = 'proposal'`)) as unknown as Array<{ waiting: number; accepted: number; rejected: number }>;
  return { waiting: r?.waiting ?? 0, accepted: r?.accepted ?? 0, rejected: r?.rejected ?? 0 };
}

/**
 * The gardener's mark and merge suggestions open in this space: comment threads (lib/brain/garden/run.ts `samePairs`),
 * each its own by lib/waiting/garden.ts `gardenerComment` (a brain run's, an agent's, its thread's first, never a key
 * alone), which wait on a person (Inbox, Waiting for you) and a merge on an agent too, so they have a ceiling of their
 * own (`OPEN_PAIR_THREADS`) rather than a share of `openMax`.
 * One counts while it is open, not deleted, and no older than the run log keeps (`run_log_days`, 90), the age at which
 * a waiting proposal stops counting too (its run swept, `sweepRuns`), so unanswered ones never hold the space for good.
 */
export async function openPairThreads(db: DbOrTx, organisationId: string, spaceId: string): Promise<number> {
  const [t] = (await db.execute(sql`
    SELECT count(DISTINCT t.id)::int AS open
      FROM comment_threads t
      JOIN comments k ON k.thread_id = t.id
      JOIN pages p ON p.id = t.page_id
     WHERE t.organisation_id = ${organisationId} AND p.space_id = ${spaceId} AND p.trashed_at IS NULL AND t.resolved_at IS NULL
       AND k.deleted_at IS NULL AND ${gardenerComment("k")}
       AND t.created_at >= now() - make_interval(days => coalesce((SELECT run_log_days FROM brain_org_settings WHERE organisation_id = ${organisationId}), 90))`)) as unknown as Array<{ open: number }>;
  return t?.open ?? 0;
}

/** The lines of a note, from what the run did and the reader's own lint counts. Pure. */
export function noteLines(t: Tended, counts: Record<LintCheck, number>, waiting: number, openMax: number): string[] {
  const lines: string[] = [];
  const did = [
    t.mentions ? `linked ${plural(t.mentions, "mention of a page nothing linked to", "mentions of pages nothing linked to")}` : null,
    t.renamed ? `pointed ${plural(t.renamed, "link written with an old name", "links written with an old name")} at the page's title now` : null,
    t.caughtUp ? `brought ${plural(t.caughtUp, "page", "pages")} in line with newer pages that link to ${t.caughtUp === 1 ? "it" : "them"}` : null,
  ].filter((s): s is string => !!s);
  if (did.length) lines.push(`The gardener ${did.length === 1 ? did[0] : `${did.slice(0, -1).join(", ")} and ${did.at(-1)}`}. Each change is marked as AI, and undoing its run undoes them all.`);
  const offered = [
    t.related ? `${plural(t.related, "link to a page that reads alike", "links to pages that read alike")}, for a person to accept` : null,
    t.marks ? `marking ${plural(t.marks, "file", "files")} as another format of a doc` : null,
    t.merges ? `merging ${plural(t.merges, "page", "pages")} into another with the same title` : null,
  ].filter((s): s is string => !!s);
  if (offered.length) lines.push(`It suggested ${offered.length === 1 ? offered[0] : `${offered.slice(0, -1).join(", ")} and ${offered.at(-1)}`}; it marks and merges nothing itself.`);
  if (t.readOnly) lines.push("AI only reads in this space, so the gardener changed nothing here.");
  if (waiting) lines.push(`${plural(waiting, "suggestion of the gardener's waits", "suggestions of the gardener's wait")} for a person to review.`);
  if (t.held) lines.push(`It held back more while ${openMax} wait.`);
  if (t.behindUnchecked) lines.push(`${t.aiOff ? "AI is off" : "Its AI checks are switched off"}, so pages behind newer ones are listed, not checked.`);
  const still = LINT_CHECKS.filter((c) => counts[c] > 0).map((c) => CHECK_WORDS[c](counts[c]));
  if (still.length) lines.push(`Still to tidy: ${still.join(", ")}.`);
  return lines;
}

/** The people who manage the space and can be told now. */
async function managers(db: DbOrTx, spaceId: string): Promise<Viewer[]> {
  const rows = await db
    .select({ id: users.id, organisationId: users.organisationId, role: users.role })
    .from(spaceMembers)
    .innerJoin(users, and(eq(users.organisationId, spaceMembers.organisationId), eq(users.id, spaceMembers.userId)))
    .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.spaceRight, "manage"), eq(users.kind, "person"), isNull(users.deactivatedAt)));
  return rows.map((r) => ({ id: r.id, organisationId: r.organisationId, role: r.role, kind: "person" as const }));
}

/**
 * How long a new space is spared a note that only counts what is left to tidy: a space being filled is untidy by nature
 * (its first pages link to nothing yet), so in its first week the gardener writes only when it did something or a
 * suggestion waits (three new spaces each sent "1 thing to tidy" within minutes of being made).
 */
export const NEW_SPACE_QUIET_MS = 7 * 86_400_000;

/** Tells each person managing the space how it is, once for this period. */
export async function sendNote(db: Db, input: { run: Run; space: SpaceView; period: string; tended: Tended }): Promise<number> {
  const { run, space, period, tended } = input;
  const { openMax } = gardenOptions((await orgSwitch(db, run.organisationId, "garden")).options);
  const { waiting } = await gardenSuggestions(db, run.organisationId, space.id);
  const [made] = await db.select({ at: spaces.createdAt }).from(spaces).where(eq(spaces.id, space.id));
  const young = !!made && Date.now() - made.at.getTime() < NEW_SPACE_QUIET_MS;
  let told = 0;
  for (const person of await managers(db, space.id)) {
    const lint = await lintSpace(db, person, space.id);
    if (!lint) continue;
    const total = LINT_CHECKS.reduce((n, c) => n + lint.counts[c], 0);
    const did = tended.renamed + tended.mentions + tended.caughtUp + tended.related + tended.marks + tended.merges;
    if (!total && !did && !waiting) continue;
    if (young && !did && !waiting) continue;
    const lines = noteLines(tended, lint.counts, waiting, openMax);
    const written = await notify(db, [
      {
        organisationId: run.organisationId,
        userId: person.id,
        kind: NOTE_KIND,
        title: total ? `${space.name}: ${plural(total, "thing", "things")} to tidy` : `${space.name} is tidy`,
        body: lines.join("\n"),
        href: `/s/${space.slug}/contents?view=checks`,
        context: "The gardener",
        actorId: run.actorId,
        byAi: true,
        dedupeKey: `${NOTE_KIND}:${space.id}:${period}`,
      },
    ]);
    told += written.length;
  }
  return told;
}

export interface GardenNote {
  /** The space's last finished run, or null before its first. */
  last: { runId: string; status: string; reason: string | null; at: Date; /** When it began, which "Tend this space now" counts its hour from. */ startedAt: Date; /** Pages it changed. */ pages: number; suggestions: number } | null;
  waiting: number;
  accepted: number;
  rejected: number;
  /** When it tends here next (in the past: due now); null while it is off here. */
  next: Date | null;
  off: OffReason | null;
}

/** The note for a reader of the space: its last run, its suggestions and when it tends next. */
export async function gardenNote(db: DbOrTx, viewer: Viewer, space: Pick<SpaceView, "id" | "kind">, now = new Date()): Promise<GardenNote> {
  const org = viewer.organisationId;
  const [last] = await db
    .select()
    .from(brainRuns)
    .where(and(eq(brainRuns.organisationId, org), eq(brainRuns.capability, "garden"), eq(brainRuns.spaceId, space.id), sql`${brainRuns.status} <> 'running'`))
    .orderBy(desc(brainRuns.startedAt))
    .limit(1);
  const items = last
    ? ((await db.execute(sql`
        SELECT count(DISTINCT page_id) FILTER (WHERE kind = 'version')::int AS pages,
               count(DISTINCT proposal_id) FILTER (WHERE kind = 'proposal')::int AS suggestions
          FROM brain_items WHERE run_id = ${last.id}`)) as unknown as Array<{ pages: number; suggestions: number }>)[0]
    : null;
  const suggestions = await gardenSuggestions(db, org, space.id);
  const off = space.kind === "mirrored" ? ("space-off" as const) : await whyOff(db, org, "garden", space.id);
  let next: Date | null = null;
  if (!off) {
    const options = gardenOptions((await orgSwitch(db, org, "garden")).options);
    const zone = (await organisationDefaults(db, org)).timeZone;
    const { period, due } = gardenPeriod(now, options, zone);
    const [ran] = await db
      .select({ id: brainRuns.id })
      .from(brainRuns)
      .where(and(eq(brainRuns.organisationId, org), eq(brainRuns.capability, "garden"), eq(brainRuns.slot, gardenSlot(space.id, period)), sql`${brainRuns.status} <> 'failed'`));
    next = ran ? zonedInstant(addDays(period, options.cadence === "weekly" ? 7 : 1), options.hour, zone) : due;
  }
  return {
    last: last ? { runId: last.id, status: last.status, reason: last.reason, at: last.finishedAt ?? last.startedAt, startedAt: last.startedAt, pages: items?.pages ?? 0, suggestions: items?.suggestions ?? 0 } : null,
    ...suggestions,
    next,
    off,
  };
}
