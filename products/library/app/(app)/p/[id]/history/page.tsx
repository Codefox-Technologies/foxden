import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { clientName } from "@/lib/ai-sessions/register";
import { sessionsOfVersions } from "@/lib/ai-sessions/segment";
import { togetherSettings } from "@/lib/config/env";
import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { aiSessions } from "@/lib/db/schema";
import { breadcrumbs, getPage } from "@/lib/pages/queries";
import { canEditPages } from "@/lib/spaces/access";
import { versionHistory } from "@/lib/history/history";
import { madeFrom } from "@/lib/render/provenance";
import { fileScans } from "@/lib/files/release";
import { HistoryFilter, VersionActions, WithdrawSent } from "@/components/history/HistoryControls";
import { dayStart, sentRecord, type Sent } from "@/lib/history/sent";
import { spaceRightIncludes } from "@codefox/shared/access";
import { shortDate } from "@codefox/shared/format";
import { authorLabel, machineWord, noteLabel, VersionMachineLine } from "@/components/history/provenance";
import { BookmarkIcon } from "@/components/icons";
import { StateChip } from "@/components/StateChip";
import { personHueMap } from "@/packages/brand/react/person-hues";
import { Count, ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { sessionHref } from "@/lib/ai-sessions/words";
import { MadeFrom } from "@/components/render/MadeFrom";
import { MadeFromList } from "@/components/history/MadeFromList";
import { sourcesOf } from "@/lib/history/made-from";
import { DayMonth } from "@/components/LocalTime";
import { buttonClass, Select } from "@/packages/brand/react/controls";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { ReaderTimeline } from "@/packages/brand/react/ReaderTimeline";
import styles from "@/components/history/history.module.css";
import { PageBand } from "@/components/shell/PageBand";
import { Crumbs, pageCrumbs } from "@/components/shell/Crumbs";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ before?: string; show?: string }> };

/** Where a send went, in words: never to whom. */
function sentWhere(s: Sent): string {
  if (s.via === "room") return `${s.action === "published" ? "Published in" : "Added to"} ${s.room ? `\u201c${s.room.name}\u201d` : "a room"}${s.cut === "locked" ? " (its locked cut)" : ""}`;
  if (s.via === "share") return `Shared by ${s.kind === "email" ? "email" : "link"}${s.revoked_at ? " (since revoked)" : ""}`;
  return s.note ? `Sent: ${s.note}` : "Sent another way";
}

// How a version was made, as a fact beside it: never a verb, which would read as one of the row's actions.
const CHANNEL: Record<string, string> = { editor: "Editor", mcp: "Written by an AI", import: "Copied in", sync: "Folder sync", restore: "A restored version", proposal: "Accepted suggestion", rename: "Links updated", render: "PDF export" };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const user = await requirePageUser();
  const page = await getPage(getDb(), viewerOf(user), (await params).id);
  return { title: page ? `History of ${page.title}` : "Not found" };
}

/**
 * A hundred versions at a time (`?before=` a version number). The credential flag is shown only to those
 * who may know of it. Missing and unreadable are the same 404.
 */
export default async function HistoryPage({ params, searchParams }: Props) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const id = (await params).id;
  const query = await searchParams;
  const raw = textParam(query.before);
  const before = raw && /^\d+$/.test(raw) ? Number(raw) : undefined;
  const named = textParam(query.show) === "named";
  const history = await versionHistory(getDb(), viewer, id, before, { named });
  if (!history) notFound();
  const { page, versions, latest } = history;
  const canChange = canEditPages(page.space) && !page.trashedAt;
  const sessions = await sessionsOfVersions(getDb(), viewer.organisationId, versions, togetherSettings().aiSessionIdleMs);
  const ids = [...new Set(sessions.values())];
  const clients = new Map(ids.length ? (await getDb().select({ id: aiSessions.id, client: aiSessions.client }).from(aiSessions).where(and(eq(aiSessions.organisationId, viewer.organisationId), inArray(aiSessions.id, ids)))).map((r) => [r.id, clientName(r.client)]) : []);
  const made = page.kind === "file" && versions.some((v) => v.channel === "render") ? await madeFrom(getDb(), viewer, page.id, versions.map((v) => v.number)) : new Map();
  const sources = await sourcesOf(getDb(), viewer, page.id, versions.map((v) => v.number));
  const sent = spaceRightIncludes(page.space.right, "edit") ? await sentRecord(getDb(), viewer, page.id, versions.map((v) => v.number)) : new Map<number, Sent[]>();
  // A file's or an artifact's scans: one not scanned is said to be that, not to hold a credential.
  const scans = page.kind === "doc" ? new Map() : await fileScans(getDb(), viewer.organisationId, page.id, versions.map((v) => v.number));
  const hueOf = personHueMap(versions.map((v) => ({ id: v.authorIds[0] ?? v.authors[0] ?? "someone" })));
  const base = `/p/${page.id}/history`;
  const here = named ? { show: "named" } : {};
  const compare = (from: number, to: number) => hrefWith(`${base}/compare`, { from, to });
  // The version before each row's (numbers can skip: a move without its history keeps only the latest).
  const older = (i: number) => versions[i + 1]?.number ?? history.nextOlder;
  const compareForm = versions.length > 1 && (
    <form action={`${base}/compare`} method="get" className={`lib-compare-form ${styles.compare}`} aria-label="Compare two versions">
      <label className="lib-row">
        <span>Compare version</span>
        <Select name="from" defaultValue={versions[1]!.number} search={false}>
          {versions.map((v) => <option key={v.number} value={v.number}>{v.number}</option>)}
        </Select>
      </label>
      <label className="lib-row">
        <span>with version</span>
        <Select name="to" defaultValue={versions[0]!.number} search={false}>
          {versions.map((v) => <option key={v.number} value={v.number}>{v.number}</option>)}
        </Select>
      </label>
      <button type="submit" className={buttonClass()}>Compare</button>
    </form>
  );
  const headSentence =
    latest === null ? (
      "No versions yet."
    ) : (
      <>
        Every saved version of <Link className="fx-link" href={`/p/${page.id}`}>{page.title}</Link>, newest first. Open a number to read that version{canChange && page.kind === "doc" ? ", and restore any of them from its menu" : ""}.
      </>
    );
  return (
    <div className="lib-page lib-wide">
      <Crumbs items={pageCrumbs(page, await breadcrumbs(getDb(), page), [{ label: "History" }])} />
      <PageBand>
        <PageHeader title="History" description={headSentence} />
      </PageBand>
      {/* The versions are their own region, named by the timeline: a section of the same name around it would be a second landmark. */}
      <div>
        {named && latest === null && (
          <EmptyState moment="empty" title="No named versions yet" hint="Name a version from its menu in the list of all versions. Rooms and share links offer named versions first." action={<Link className="fx-btn" href={base}>Show all versions</Link>} />
        )}
        {latest !== null && (
          <div className="lib-versions">
            <ReaderTimeline
              aria-label="Versions"
              order="descending"
              groupBy="day"
              filters={
                <ToolbarBand label="Which versions">
                  <HistoryFilter action={base} named={named} />
                  <span className="fx-toolbar-note">
                    <Count>{versions.length}</Count> {named ? (versions.length === 1 ? "named version" : "named versions") : versions.length === 1 ? "version" : "versions"}
                    {history.nextOlder !== null && ", more below"}
                  </span>
                </ToolbarBand>
              }
              empty={<EmptyState bare moment="empty" title="No named versions yet" hint="Name a version on its row here, or as you save it. Rooms and share links offer named versions first." />}
              events={versions.map((v, i) => ({
                key: v.number,
                id: `version-${v.number}`,
                at: v.createdAt,
                by: { name: v.authors.map(authorLabel).join(", ") || "Someone", hue: hueOf.get(v.authorIds[0] ?? v.authors[0] ?? "someone") },
                title: (
                  <span className="lib-version-tags">
                    <Link href={page.kind === "file" ? `/p/${page.id}?v=${v.number}` : compare(v.number, v.number)} data-preview-page={page.id} data-preview-version={v.number} aria-label={`Read version ${v.number}`}>
                      <strong>Version {v.number}</strong>
                    </Link>
                    {v.name && <StateChip state="quiet" icon={<BookmarkIcon />}>{v.name}</StateChip>}
                    {v.number === latest && <StateChip state="quiet">Latest</StateChip>}
                    {sent.get(v.number)?.some((x) => x.signs_off) && <StateChip state="quiet">Sent</StateChip>}
                    {scans.get(v.number)?.state === "not-scanned" && scans.get(v.number)?.held ? (
                      <StateChip state="attention" title="Its text could not be read, so it cannot be shared, put in a room or exported, nor read by an agent, until a manager releases it">Not scanned</StateChip>
                    ) : (
                      v.credentialFlagged &&
                      (scans.get(v.number)?.credential ?? true) && (
                        <StateChip state="danger" title="It cannot be shared, put in a room or exported until the value is removed or, for a file, a manager releases it">Holds a credential</StateChip>
                      )
                    )}
                    <span className="lib-version-menu">
                      <VersionActions
                        pageId={page.id}
                        version={v.number}
                        name={v.name}
                        changesHref={older(i) !== null ? compare(older(i)!, v.number) : null}
                        canRestore={canChange && page.kind === "doc" && v.number !== latest}
                        canName={canChange}
                        baseVersion={latest}
                        sessionId={canChange ? (sessions.get(v.number) ?? null) : null}
                      />
                    </span>
                  </span>
                ),
                children: (
                  <>
                    {made.has(v.number) ? <p className="lib-version-note"><MadeFrom from={made.get(v.number)!} /></p> : v.note && <p className="lib-version-note" title={noteLabel(v.note)}>{noteLabel(v.note)}</p>}
                    {sources.has(v.number) && <p className="lib-version-note"><MadeFromList sources={sources.get(v.number)!} /></p>}
                    <p className="lib-version-how">
                      {machineWord(v) ? (
                        <VersionMachineLine version={{ ...v, authors: [] }} client={clients.get(sessions.get(v.number) ?? "")} compact>
                          {sessions.has(v.number) ? <Link className={styles.sessionLink} href={sessionHref(sessions.get(v.number)!)} aria-label={`Its session, the AI session that wrote version ${v.number}`}>Its session</Link> : null}
                        </VersionMachineLine>
                      ) : (
                        v.channel !== "editor" && <span>{CHANNEL[v.channel] ?? v.channel}</span>
                      )}
                      {older(i) !== null && (
                        <span className="lib-version-changes">
                          <Link className="fx-link lib-touch-link" href={compare(older(i)!, v.number)} aria-label={`See what changed in version ${v.number}`}>
                            See what changed
                          </Link>
                        </span>
                      )}
                    </p>
                    {(sent.get(v.number) ?? []).map((x, k) => (
                      <p key={k} className="lib-version-how">
                        <span>{sentWhere(x)}</span>
                        <span>{x.via === "outside" ? shortDate(dayStart(x.sent_on), { timeZone: "UTC" }) : <DayMonth at={x.at} />}</span>
                        <span>{x.via === "outside" ? `recorded by ${x.by}` : x.by}</span>
                        {x.via === "outside" && canChange && <WithdrawSent pageId={page.id} sendId={x.id} version={v.number} sentOn={x.sent_on} note={x.note} />}
                      </p>
                    ))}
                  </>
                ),
              }))}
            />
            {compareForm}
          </div>
        )}
        <nav className="lib-row" aria-label="More versions" style={{ marginTop: "var(--fx-space-3)" }}>
          {before !== undefined && <Link href={hrefWith(base, here)}>Newest versions</Link>}
          {history.nextOlder !== null && <Link href={hrefWith(base, { ...here, before: versions[versions.length - 1]!.number })}>Older versions</Link>}
        </nav>
      </div>
    </div>
  );
}
