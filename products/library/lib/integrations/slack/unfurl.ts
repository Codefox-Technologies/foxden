/**
 * Link cards in Slack, the half that reads and sends: the delivery lane's `library.deliver.slack.unfurl` job
 * (lib/outbox/handlers/slack.ts), queued by the event route (./events.ts) once Slack's signature held.
 *
 * The job carries only what the event said: the links (each with its page id), where they were posted and the
 * event's id. Here the pages are read, the rule (`isCompanyWide`, ./card.ts) keeps the company-wide ones, and
 * those get a card through the suite's Slack client (`unfurlSlackLinks`). A link to any other page, or to no page,
 * gets nothing: when no link is left, Slack is never called and shows its own preview.
 *
 * Each card sent is recorded in the audit (`page.unfurled`, the page by id, no actor, no detail), which Admin's
 * Activity log reads. A card is news only while the message is new, so a job first tried more than `STALE_MS`
 * after the event is dropped; Slack's own transient failures are tried again by the queue, and a refusal (a token
 * without `links:write`, a link Slack will not unfurl) is logged and not.
 */
import { unfurlSlackLinks, type SlackUnfurl } from "@codefox/shared/integrations/slack";
import { and, desc, eq, inArray } from "drizzle-orm";
import { slackUnfurls } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { audit, pages, spaces, versions, type PageKind } from "@/lib/db/schema";
import type { BlobStore } from "@/lib/files/store";
import { newId } from "@/lib/ids";
import { artifactDescription, docDescription, fileDescription, isCompanyWide, unfurlCard, type PageFacts } from "./card";
import type { PageLink } from "./links";

/** A card is for a message just posted: a job first tried later than this is dropped. */
export const STALE_MS = 10 * 60_000;

/** How much of an artifact's HTML is read for its description: its head and first words are well inside. */
const ARTIFACT_HEAD_BYTES = 64 * 1024;

/** The job's payload, as ./events.ts writes it. */
export interface UnfurlJob {
  eventId: string;
  /** Where the links were posted: a message's channel and ts, or a composer's unfurl id and source. */
  channel: string | null;
  ts: string | null;
  unfurlId: string | null;
  source: string | null;
  links: PageLink[];
  /** When the event was taken, ISO. */
  at: string;
}

/** A page as the rule and the card read it, with its newest version. */
export interface PageRow extends PageFacts {
  id: string;
  organisationId: string;
  title: string;
  kind: PageKind;
  spaceName: string;
  createdAt: Date;
  latest: { createdAt: Date; markdown: string | null; blobHash: string | null; fileName: string | null; credentialFlagged: boolean; purgedAt: Date | null } | null;
}

/** The pages by id, with their spaces and newest versions; an unknown id is simply not there. No access check: the caller applies the rule. */
export async function findPages(db: DbOrTx, ids: readonly string[]): Promise<PageRow[]> {
  if (!ids.length) return [];
  const rows = await db
    .select({
      id: pages.id,
      organisationId: pages.organisationId,
      title: pages.title,
      kind: pages.kind,
      trashedAt: pages.trashedAt,
      confidential: pages.confidential,
      createdAt: pages.createdAt,
      spaceName: spaces.name,
      visibility: spaces.visibility,
      deletedAt: spaces.deletedAt,
      archivedAt: spaces.archivedAt,
    })
    .from(pages)
    .innerJoin(spaces, and(eq(spaces.id, pages.spaceId), eq(spaces.organisationId, pages.organisationId)))
    .where(inArray(pages.id, [...new Set(ids)]));
  if (!rows.length) return [];
  const latest = await db
    .selectDistinctOn([versions.pageId], {
      pageId: versions.pageId,
      createdAt: versions.createdAt,
      markdown: versions.markdown,
      blobHash: versions.blobHash,
      fileName: versions.fileName,
      credentialFlagged: versions.credentialFlagged,
      purgedAt: versions.purgedAt,
    })
    .from(versions)
    .where(inArray(versions.pageId, rows.map((r) => r.id)))
    .orderBy(versions.pageId, desc(versions.number));
  const byPage = new Map(latest.map(({ pageId, ...v }) => [pageId, v]));
  return rows.map(({ visibility, deletedAt, archivedAt, ...r }) => ({ ...r, space: { visibility, deletedAt, archivedAt }, latest: byPage.get(r.id) ?? null }));
}

/** The first bytes of a blob, as text; null when it cannot be read. */
async function readHead(store: BlobStore, hash: string): Promise<string | null> {
  try {
    const parts: Buffer[] = [];
    for await (const chunk of await store.read(hash, { start: 0, end: ARTIFACT_HEAD_BYTES - 1 })) parts.push(Buffer.from(chunk as Uint8Array));
    return Buffer.concat(parts).toString("utf8");
  } catch {
    return null;
  }
}

/**
 * A page's description for its card. A version a credential was found in gives none (the card would carry it into
 * Slack), and neither does a purged file version.
 */
export async function describePage(row: PageRow, store: () => BlobStore): Promise<string | null> {
  const v = row.latest;
  if (!v || v.purgedAt) return null;
  if (row.kind === "file") return fileDescription(v.fileName ?? row.title);
  if (v.credentialFlagged) return null;
  if (row.kind === "doc") return docDescription(v.markdown);
  return v.blobHash ? artifactDescription(await readHead(store(), v.blobHash)) : null;
}

export interface UnfurlDeps {
  findPages(ids: readonly string[]): Promise<PageRow[]>;
  describe(row: PageRow): Promise<string | null>;
  /** The pages carded, once Slack took the cards. */
  record(rows: readonly PageRow[]): Promise<void>;
  config?: ReturnType<typeof slackUnfurls>;
  /** Slack's origin and fetch, for a test. */
  origin?: string;
  fetch?: typeof fetch;
  now?: Date;
}

export type UnfurlResult = "off" | "stale" | "none" | "sent" | "refused";

/** Cards the job's company-wide pages, or answers why not; throws only for a failure worth trying again. */
export async function sendUnfurls(job: UnfurlJob, deps: UnfurlDeps): Promise<UnfurlResult> {
  const config = deps.config === undefined ? slackUnfurls() : deps.config;
  if (!config) return "off";
  const now = deps.now ?? new Date();
  const at = Date.parse(job.at);
  if (!Number.isFinite(at) || now.getTime() - at > STALE_MS) return "stale";
  const rows = (await deps.findPages(job.links.map((l) => l.pageId))).filter(isCompanyWide);
  if (!rows.length) return "none";
  const byId = new Map(rows.map((r) => [r.id, r]));
  const unfurls: Record<string, SlackUnfurl> = {};
  const cards = new Map<string, SlackUnfurl>();
  for (const link of job.links) {
    const row = byId.get(link.pageId);
    if (!row) continue;
    let card = cards.get(row.id);
    if (!card) {
      card = unfurlCard(
        { id: row.id, title: row.title, kind: row.kind, spaceName: row.spaceName, description: await deps.describe(row), updatedAt: row.latest?.createdAt ?? row.createdAt },
        config.baseUrl,
      );
      cards.set(row.id, card);
    }
    unfurls[link.url] = card;
  }
  const where = job.unfurlId && job.source ? { unfurlId: job.unfurlId, source: job.source } : job.channel && job.ts ? { channel: job.channel, ts: job.ts } : null;
  if (!where) return "refused";
  const outcome = await unfurlSlackLinks({ token: config.token, unfurls, ...where, origin: deps.origin, fetch: deps.fetch, timeoutMs: 15_000 });
  if (outcome.kind === "ok") {
    await deps.record(rows);
    return "sent";
  }
  // Replacing a card with the same card is harmless, so even a send that may have landed (a timeout) is tried again.
  if (outcome.kind === "rate_limited" || outcome.kind === "retry") {
    throw new Error(`slack answered ${outcome.kind}${outcome.kind === "rate_limited" ? "" : `: ${outcome.code}`}`);
  }
  console.warn(`[deliver] slack unfurl refused (${outcome.kind}: ${outcome.code}${"needed" in outcome && outcome.needed ? `, needs ${outcome.needed}` : ""}); not tried again`);
  return "refused";
}

/** The audit rows for the pages carded: by id and action key, never the page's words. */
export async function recordUnfurls(db: DbOrTx, rows: readonly PageRow[]): Promise<void> {
  if (!rows.length) return;
  await db.insert(audit).values(rows.map((r) => ({ id: newId("aud"), organisationId: r.organisationId, actorId: null, action: "page.unfurled", subjectKind: "page", subjectId: r.id })));
}

/** The job's payload, read back; null for one that is not shaped as ./events.ts writes it. */
export function readJob(payload: Record<string, unknown>): UnfurlJob | null {
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const links = Array.isArray(payload.links)
    ? payload.links.filter((l): l is PageLink => !!l && typeof (l as PageLink).url === "string" && typeof (l as PageLink).pageId === "string")
    : [];
  const eventId = str(payload.eventId);
  const at = str(payload.at);
  if (!eventId || !at || !links.length) return null;
  return { eventId, at, links, channel: str(payload.channel), ts: str(payload.ts), unfurlId: str(payload.unfurlId), source: str(payload.source) };
}
