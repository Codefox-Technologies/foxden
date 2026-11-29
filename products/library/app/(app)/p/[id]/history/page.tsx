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
import { versionCount, versionHistory } from "@/lib/history/history";
import { madeFrom } from "@/lib/render/provenance";
import { fileScans } from "@/lib/files/release";
import { HistoryFilter, VersionActions, WithdrawSent } from "@/components/history/HistoryControls";
import { dayStart, sentRecord, type Sent } from "@/lib/history/sent";
import { spaceRightIncludes } from "@codefox/shared/access";
import { shortDate } from "@codefox/shared/format";
import { authorLabel, machineWord, noteLabel, VersionMachineLine } from "@/components/history/provenance";
import { VersionsCard } from "@/components/history/VersionsCard";
import { BookmarkIcon } from "@/components/icons";
import { StateChip } from "@/components/StateChip";
import { proposalsOf } from "@/lib/proposals/read";
import { personHueMap } from "@/packages/brand/react/person-hues";
import { Count, ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { sessionHref } from "@/lib/ai-sessions/words";
import { MadeFrom } from "@/components/render/MadeFrom";
import { MadeFromList } from "@/components/history/MadeFromList";
import { sourcesOf } from "@/lib/history/made-from";
import { DayMonth } from "@/components/LocalTime";
import { Person } from "@/packages/brand/react/Avatar";
import { buttonClass, Select } from "@/packages/brand/react/controls";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import styles from "@/components/history/history.module.css";
import { PageBand } from "@/components/shell/PageBand";
import { Crumbs, pageCrumbs } from "@/components/shell/Crumbs";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ before?: string; show?: string }> };

/** Where a send went, in words: never to whom (§6.4). */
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
 * A page's history (§6.4): its versions a hundred at a time, newest first (`?before=` pages on by
 * version number), each with who, when, how (an AI write marked, with a way to its session's page and
 * to revert that session), its note and name, and the credential flag for those who may know of it.
 * "Named" shows only the named versions. Any two compare; an editor restores, names and records a version as sent
 * another way, and sees where each version was sent (rooms, pinned shares, recorded sends: sent means signed off).
 * Missing and unreadable are the same 404 (§7.5).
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
  // Each AI write's session, by its id (one from before 0034 is cut by the idle gap: lib/ai-sessions/segment.ts).
  const sessions = await sessionsOfVersions(getDb(), viewer.organisationId, versions, togetherSettings().aiSessionIdleMs);
  // Who each AI write was written by: its session's client ("Claude"), said in the row in place of the channel.
  const ids = [...new Set(sessions.values())];
  const clients = new Map(ids.length ? (await getDb().select({ id: aiSessions.id, client: aiSessions.client }).from(aiSessions).where(and(eq(aiSessions.organisationId, viewer.organisationId), inArray(aiSessions.id, ids)))).map((r) => [r.id, clientName(r.client)]) : []);
  // A PDF's versions say what each was made from (§10).
  const made = page.kind === "file" && versions.some((v) => v.channel === "render") ? await madeFrom(getDb(), viewer, page.id, versions.map((v) => v.number)) : new Map();
  // And what a version saved with made_from was made from (0058), as far as this viewer may be told.
  const sources = await sourcesOf(getDb(), viewer, page.id, versions.map((v) => v.number));
  // Where each version was sent, for the page's editors (lib/history/sent.ts), as page_history's sent.
  const sent = spaceRightIncludes(page.space.right, "edit") ? await sentRecord(getDb(), viewer, page.id, versions.map((v) => v.number)) : new Map<number, Sent[]>();
  // A file's or an artifact's scans (§16.4): one not scanned is said to be that, not to hold a credential.
  const scans = page.kind === "doc" ? new Map() : await fileScans(getDb(), viewer.organisationId, page.id, versions.map((v) => v.number));
  // Its suggestions, for the time line's lane (a doc's only; null for anything else).
  const proposals = page.kind === "doc" && !named ? ((await proposalsOf(getDb(), viewer, page.id, { status: "all" })) ?? []) : [];
  // Each author one colour on this screen (den canon v9, 7.9), by their id, or an imported author's git name.
  const hueOf = personHueMap(versions.map((v) => ({ id: v.authorIds[0] ?? v.authors[0] ?? "someone" })));
  const now = new Date();
  const base = `/p/${page.id}/history`;
  const here = named ? { show: "named" } : {};
  const compare = (from: number, to: number) => hrefWith(`${base}/compare`, { from, to });
  // The version before each row's (numbers can skip: a move without its history keeps only the latest).
  const older = (i: number) => versions[i + 1]?.number ?? history.nextOlder;
  const compareForm = versions.length > 1 && (
    // The table's foot at the default control size (36px, 14px), as every other button on the screen.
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
  // The head says what the screen is for, once and on one line (den canon v9, 4.4): the crumbs name the page, the card's
  // lane and the toolbar band count the versions, and Help says a version never changes.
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
      {/* Vulpes' instrument heads the history (owner, ruling B): every version on the time line up to now. */}
      <VersionsCard pageId={page.id} title={page.title} total={named ? versions.length : await versionCount(getDb(), viewer.organisationId, page.id)} versions={versions} sessions={sessions} proposals={proposals} now={now} history={false} />

      {/* The table is its own region, named by its caption: a section of the same name around it would be a second landmark. */}
      <div>
        {named && latest === null && (
          <EmptyState moment="empty" title="No named versions yet" hint="Name a version from its menu in the list of all versions. Rooms and share links offer named versions first." action={<Link className="fx-btn" href={base}>Show all versions</Link>} />
        )}
        {latest !== null && (
          <Table
            caption="Versions"
            className="lib-versions"
            layout="fixed"
            stack="line"
            toolbar={
              <ToolbarBand label="Which versions">
                <HistoryFilter action={base} named={named} />
                <span className="fx-toolbar-note">
                  <Count>{versions.length}</Count> {named ? (versions.length === 1 ? "named version" : "named versions") : versions.length === 1 ? "version" : "versions"}
                  {history.nextOlder !== null && ", more below"}
                </span>
              </ToolbarBand>
            }
            footer={compareForm || undefined}
          >
            <THead>
              <Tr>
                <Th width={76}>Version</Th>
                <Th>What changed, who and when</Th>
                <Th width={56}>
                  <span className="fx-sr-only">Actions</span>
                </Th>
              </Tr>
            </THead>
            <TBody>
              {!versions.length && <TableEmpty columns={3} moment="empty" title="No named versions yet" hint="Name a version on its row here, or as you save it. Rooms and share links offer named versions first." />}
              {versions.map((v, i) => (
                <Tr key={v.number} id={`version-${v.number}`}>
                  <Td>
                    <span className="lib-version-tags">
                      {/* Reads that version in the side panel; its href is where a new tab goes. */}
                      <Link href={page.kind === "file" ? `/p/${page.id}?v=${v.number}` : compare(v.number, v.number)} data-preview-page={page.id} data-preview-version={v.number} aria-label={`Read version ${v.number}`}>
                        <strong>{v.number}</strong>
                      </Link>
                    </span>
                  </Td>
                  <Td>
                    <div>
                      {/* What marks this version (its name, the latest, sent, a flag) heads its line, where it has the row's width. */}
                      <p className="lib-version-marks">
                        {v.name && <StateChip state="quiet" icon={<BookmarkIcon />}>{v.name}</StateChip>}
                        {v.number === latest && <StateChip state="quiet">Latest</StateChip>}
                        {sent.get(v.number)?.some((x) => x.signs_off) && <StateChip state="quiet">Sent</StateChip>}
                        {scans.get(v.number)?.state === "not-scanned" && scans.get(v.number)?.held ? (
                          <StateChip state="attention" title="Vulpes could not read its text, so it cannot be shared, put in a room or exported, nor read by an agent, until a manager releases it">Not scanned</StateChip>
                        ) : (
                          v.credentialFlagged &&
                          (scans.get(v.number)?.credential ?? true) && (
                            <StateChip state="danger" title="It cannot be shared, put in a room or exported until the value is removed or, for a file, a manager releases it">Holds a credential</StateChip>
                          )
                        )}
                      </p>
                      {made.has(v.number) ? <p className="lib-version-note"><MadeFrom from={made.get(v.number)!} /></p> : v.note && <p className="lib-version-note" title={noteLabel(v.note)}>{noteLabel(v.note)}</p>}
                      {sources.has(v.number) && <p className="lib-version-note"><MadeFromList sources={sources.get(v.number)!} /></p>}
                      <p className="lib-version-how">
                        <Person name={authorLabel(v.authors[0] ?? "Someone")} size="xs" hue={hueOf.get(v.authorIds[0] ?? v.authors[0] ?? "someone")}>
                          {v.authors.map(authorLabel).join(", ") || "Someone"}
                        </Person>
                        <span className="lib-part"><DayMonth at={v.createdAt} /></span>
                        {/* What wrote it: a machine in the machine line (den canon v9, 7.6), a person's own channel in words. */}
                        {machineWord(v) ? (
                          <VersionMachineLine version={{ ...v, authors: [] }} client={clients.get(sessions.get(v.number) ?? "")} compact>
                            {sessions.has(v.number) ? <Link className={styles.sessionLink} href={sessionHref(sessions.get(v.number)!)} aria-label={`Its session, the AI session that wrote version ${v.number}`}>Its session</Link> : null}
                          </VersionMachineLine>
                        ) : (
                          // Written in the editor is the ordinary case and goes unsaid; any other way in is named.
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
                    </div>
                  </Td>
                  <Td align="end">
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
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <nav className="lib-row" aria-label="More versions" style={{ marginTop: "var(--fx-space-3)" }}>
          {before !== undefined && <Link href={hrefWith(base, here)}>Newest versions</Link>}
          {history.nextOlder !== null && <Link href={hrefWith(base, { ...here, before: versions[versions.length - 1]!.number })}>Older versions</Link>}
        </nav>
      </div>
    </div>
  );
}
