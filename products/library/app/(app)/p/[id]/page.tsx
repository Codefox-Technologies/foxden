import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { formatRelativeTime } from "@codefox/shared/format";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { canEditLive } from "@/lib/collab/page-token";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { backlinks } from "@/lib/links/queries";
import { pageSource, type PageSource } from "@/lib/mirror/source";
import { pageFacts, pagesInside } from "@/lib/pages/overview";
import { recordVisit } from "@/lib/pages/personal";
import { breadcrumbs, getPage, isFavourite, latestVersion, pageHistory, spacePages, TRASH_DAYS, type TreePage, type VersionRow } from "@/lib/pages/queries";
import { canEditPages } from "@/lib/spaces/access";
import { OVERVIEW_KEY } from "@/lib/brain/page/key";
import { whyOff } from "@/lib/brain/settings";
import { aiReady } from "@/lib/ai/status";
import { OverviewRefreshButton } from "@/components/brain/BriefMe";
import { forOneParty } from "@/lib/spaces/types";
import { allowedFrom, COLLABORATION_DEFAULTS, spaceCollaboration } from "@/lib/spaces/collaboration";
import { LivePage } from "@/components/live/LivePage";
import { FileSection } from "@/components/files/FileSection";
import { AddTextMenuItem, FolderView } from "@/components/pages/FolderView";
import { PageActions } from "@/components/pages/PageActions";
import { PageKeys } from "@/components/pages/PageKeys";
import { PageKeyChange, PageKeyDialog, PageKeyMenuItem } from "@/components/pages/PageKey";
import { PageClassificationChange, PageClassificationDialog, PageClassificationMenuItem } from "@/components/pages/PageClassification";
import { classificationsOf, classificationWords, keptFromRooms, NOT_MARKED, type Classification } from "@/lib/pages/classification";
import { ArtifactView } from "@/components/artifacts/ArtifactView";
import { ChangedSince } from "@/components/history/ChangedSince";
import { PageBody } from "@/components/pages/PageBody";
import { ReachableScroll } from "@/components/pages/ReachableScroll";
import { ReadingAside } from "@/components/pages/ReadingAside";
import { NewPageInside, PageHead, RestoreButton } from "@/components/pages/PageControls";
import { LinkedFrom } from "@/components/links/LinkedFrom";
import { LocalGraph } from "@/components/graph/LocalGraph";
import { localGraph } from "@/lib/graph/query";
import { PageTable } from "@/components/spaces/PageTable";
import { FolderSentence } from "@/components/spaces/SpacePages";
import { AddPages } from "@/components/pages/AddPages";
import { treeNodes } from "@/app/(app)/s/[slug]/tree-nodes";
import { pagesForFolder } from "@/components/spaces/move-places";
import { PageThreads } from "@/components/comments/PageThreads";
import { ProposalsBar } from "@/components/proposals/ProposalsBar";
import { TemplateMenuItem } from "@/components/templates/TemplateMenuItem";
import { WatchButton } from "@/components/watches/WatchButton";
import { madeBy } from "@/components/history/provenance";
import { PageBand } from "@/components/shell/PageBand";
import { ReadLayout } from "@/components/pages/ReadLayout";
import { ShowAuthors } from "@/components/history/ShowAuthors";
import { ShowAuthorsToggle } from "@/components/history/ShowAuthorsToggle";
import { askOffered } from "@/lib/ask/limits";
import { templatesFor } from "@/lib/templates/list";
import { isStarterTemplate } from "@/lib/templates/starters";
import { versionCount } from "@/lib/history/history";
import { subtitleOf } from "@/lib/pages/subtitle";
import { DayMonth } from "@/components/LocalTime";
import { StateChip } from "@/components/StateChip";
import { Person } from "@/packages/brand/react/Avatar";
import { FactsStrip } from "@/packages/brand/react/FactsStrip";
import { Crumbs, pageCrumbs } from "@/components/shell/Crumbs";
import { RenditionLinks } from "@/components/pages/RenditionLinks";
import { documentOf, renditionsOf, type RenditionRef } from "@/lib/pages/renditions";

type Params = { params: Promise<{ id: string }>; searchParams?: Promise<{ v?: string; new?: string; made?: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const user = await requirePageUser();
  const page = await getPage(getDb(), viewerOf(user), (await params).id);
  return { title: page?.title ?? "Not found" };
}

/**
 * Where a page may move in its own space: the top level, or under any live page that is not itself or
 * inside it. A file is not offered: its page is its preview, with nowhere to show pages inside it.
 */
function moveOptions(pages: TreePage[], page: { id: string; spaceId: string }, spaceName: string) {
  const mine = pages.filter((p) => p.spaceId === page.spaceId);
  const out: Array<{ id: string; label: string }> = [{ id: "", label: `The top of ${spaceName}` }];
  const walk = (parentId: string | null, path: string[]) => {
    for (const p of mine.filter((x) => x.parentId === parentId)) {
      if (p.id === page.id) continue;
      if (p.kind !== "file") out.push({ id: p.id, label: [...path, p.title].join(" / ") });
      walk(p.id, [...path, p.title]);
    }
  };
  walk(null, []);
  return out;
}

/** Where a mirrored page lives (§5.7): its file and commit, each opening on GitHub when the repository is there. */
function MirrorSource({ source }: { source: PageSource }) {
  const file = source.path && (source.links.file ? <a href={source.links.file}>{source.path}</a> : <code>{source.path}</code>);
  const commit = source.commit && (source.links.commit ? <a href={source.links.commit}>{source.commit.slice(0, 10)}</a> : <code>{source.commit.slice(0, 10)}</code>);
  return (
    <div className="lib-banner" role="note" aria-label="Source">
      <span>
        From git{file && <>: {file}</>} in {source.label} ({source.branch}){commit && <>, at {commit}</>}. It is edited there, and each push shows up here.
      </span>
    </div>
  );
}

/**
 * Who made the version on screen and when, which version it is, and the way to its history (owner, ruling B:
 * the one way there), as one quiet line under the title (owner: a strip of boxes stood between the
 * title and the words). A folder is not a record, so it has none.
 */
function Byline({ pageId, version, total, file = false, authors = false }: { pageId: string; version: VersionRow; total: number; file?: boolean; /** A live doc: Show authors draws over its body (components/history/ShowAuthors.tsx). */ authors?: boolean }) {
  const by = madeBy(version);
  // A person's version of a file is a copy they uploaded, never an edit.
  const made = file && by.label === "Edited by" ? { ...by, label: "Uploaded by" } : by;
  return (
    <p className="lib-scope lib-byline">
      <span className="lib-part">
        {made.label} {made.who.length === 1 ? <Person name={made.who[0]} size="xs" /> : made.who.join(", ") || "someone"}
      </span>
      <span className="lib-part"><DayMonth at={version.createdAt} /></span>
      {/* The newest version's number, and how many are kept when earlier ones were dropped (a move without its history). */}
      <span className="lib-part">{total === version.number ? `Version ${version.number}` : total === 1 ? `Version ${version.number}, the only one kept` : `Version ${version.number}, ${total} kept`}</span>
      <span className="lib-part"><Link className="lib-touch-link" href={`/p/${pageId}/history`}>History</Link></span>
      {authors && <span className="lib-part"><ShowAuthorsToggle pageId={pageId} /></span>}
    </p>
  );
}

/** What else a record says about itself, only where it has any: its fixed name (to its editors), how it is marked, and its other formats. */
function RecordFacts({ pageKey, keyEditable, marks, renditions, renditionOf }: { pageKey: string | null; keyEditable: boolean; marks: Classification; renditions: RenditionRef[]; renditionOf: { id: string; title: string } | null }) {
  const marked = classificationWords(marks);
  const items = [
    // Its key (0047), a fixed name to a person: what an app or agent saving by it finds, wherever the page sits in its
    // space. Only its editors, who set and change it here, are shown it: to everyone else it is nothing to act on.
    ...(pageKey && keyEditable ? [{ key: "page-key", label: "Fixed name", value: pageKey, mono: true, sub: <>Apps and agents save to this page by it. <PageKeyChange /></> }] : []),
    // How it is marked (0059): a room refuses a page marked internal or confidential. Its editors change it here.
    ...(marked ? [{ key: "marked", label: "Marked", value: marked, sub: <>{keptFromRooms(marks) ? "No room shows it." : "Rooms may show it."}{keyEditable && <> <PageClassificationChange /></>}</> }] : []),
    // One page per document (H8): a doc's other formats, or the doc a file is one of, as far as the reader may open them.
    ...(renditions.length ? [{ key: "renditions", label: "Also as", value: <RenditionLinks renditions={renditions} /> }] : []),
    ...(renditionOf ? [{ key: "rendition-of", label: "A rendition of", value: <Link className="lib-touch-link" href={`/p/${renditionOf.id}`}>{renditionOf.title}</Link> }] : []),
  ];
  return items.length ? <FactsStrip className="lib-provenance" aria-label="About this page" items={items} /> : null;
}

/**
 * A page: its breadcrumbs, a doc live in the editor (read only to a reader, and on a trashed page),
 * its history, and what the person may do to it. Missing and unreadable are the same 404 (§7.5). A
 * trashed page still opens, says so, and offers Restore to an editor. A mirrored page (§5.7) says
 * where it lives and is drawn from its latest version, with no editor and nothing to change. A folder
 * (`isFolder`) shows what it holds instead of an empty editor; any other page that holds pages lists
 * them under its text. Phase 3's slots are drawn in place, each nothing until its
 * stream fills it: Watch and "make a template" in the head, the suggestions waiting under it, and a page's
 * threads under its body when it is not drawn live.
 */
export default async function PageView({ params, searchParams }: Params) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const page = await getPage(getDb(), viewer, (await params).id);
  if (!page) notFound();
  const canEdit = canEditPages(page.space);
  const source = page.space.kind === "mirrored" ? await pageSource(getDb(), page.id) : null;
  const spaceHref = `/s/${page.space.slug}`;
  const [crumbs, latest, history, favourite, pages, linkedFrom, facts, inside, local, collaboration, marks, renditions, renditionOf] = await Promise.all([
    breadcrumbs(getDb(), page),
    latestVersion(getDb(), page.id),
    // The newest version, for the head's line; its versions' time line is the history screen's (ruling B).
    pageHistory(getDb(), viewer, page.id, { limit: 1 }),
    isFavourite(getDb(), viewer, page.id),
    // Where it may move (`moveOptions`): its own space's pages, not every page the reader can read.
    canEdit ? spacePages(getDb(), viewer, page.spaceId) : Promise.resolve([]),
    backlinks(getDb(), viewer, page.id),
    pageFacts(getDb(), viewer, [page.id]),
    pagesInside(getDb(), viewer, page),
    page.trashedAt ? Promise.resolve(null) : localGraph(getDb(), viewer, page.id),
    spaceCollaboration(getDb(), page.spaceId),
    classificationsOf(getDb(), viewer.organisationId, [page.id]).then((m) => m.get(page.id) ?? NOT_MARKED),
    page.kind === "doc" ? renditionsOf(getDb(), viewer, [page.id]).then((m) => m.get(page.id) ?? []) : Promise.resolve([]),
    page.kind === "file" ? documentOf(getDb(), viewer, page.id) : Promise.resolve(null),
  ]);
  const seen = page.trashedAt ? null : await recordVisit(getDb(), viewer, page.id);
  const query = await searchParams;
  const folder = facts.get(page.id)?.folder ?? false;
  const total = folder ? 0 : await versionCount(getDb(), viewer.organisationId, page.id);
  const newest = history?.[0];

  const changeable = canEdit && !page.trashedAt;
  // Who comments and who suggests is the space's setting; nobody does on a page in the trash.
  const together = collaboration ?? COLLABORATION_DEFAULTS;
  const canComment = !page.trashedAt && allowedFrom(together.commentsFrom, page.space.right);
  const canSuggest = !page.trashedAt && !source && page.kind === "doc" && allowedFrom(together.suggestionsFrom, page.space.right);
  const insideNodes = treeNodes(inside);
  const live = page.kind === "doc" && !source
    ? { pageId: page.id, user: { name: user.name, id: user.id }, canEdit: canEditLive(page), space: { name: page.space.name, href: spaceHref }, collabUrl: env().COLLAB_URL, canComment, canSuggest }
    : null;
  // What an empty page offers its editors to begin from: the templates "New from template" lists here, and Ask's AI where it is offered.
  // The organisation's starters are written for agents (lib/templates/starters.ts), so a person is offered the plain
  // outlines in their place; New page's "Start from" still lists them.
  const [offered, askOn] = live?.canEdit ? await Promise.all([templatesFor(getDb(), viewer, page.spaceId), askOffered(getDb(), viewer.organisationId)]) : [null, false];
  const starterTemplates = [...(offered?.own ?? []).map((t) => ({ id: t.id, title: t.title, from: null as string | null })), ...(offered?.organisation ?? []).filter((t) => !isStarterTemplate(t.title)).map((t) => ({ id: t.id, title: t.title, from: t.spaceName as string | null }))]
    .filter((t) => t.id !== page.id)
    .slice(0, 8);

  return (
    <div className="lib-page lib-page-view lib-wide lib-record">
      <Crumbs items={pageCrumbs(page, crumbs)} />
      {/* The record's head band (den canon v9, 4.1, 4.4): its title and subtitle, what may be done to it, and one
          line that says which version this is, who made it and when, and the way to its history (ruling B). A folder
          is not a record: no version line and no export (ruling C), what it holds said in its sentence. */}
      <PageBand>
        <PageHead
          subtitle={page.kind === "doc" && !folder ? subtitleOf(latest?.markdown) : folder ? <FolderSentence nodes={insideNodes} /> : null}
          extra={page.trashedAt ? null : folder ? (changeable ? <AddPages spaceId={page.spaceId} parentId={page.id} primaryLast /> : null) : <PageActions pageId={page.id} title={page.title} kind={page.kind} canEdit={changeable} />}
          history={false}
          // A record's state chip in its title (den canon v9, 4.1): the one state a page has that changes what may be done.
          state={page.trashedAt ? <StateChip state="danger">In the trash</StateChip> : undefined}
          pageId={page.id}
          title={page.title}
          canEdit={changeable}
          actions={!page.trashedAt}
          favourite={favourite}
          spaceHref={spaceHref}
          moveOptions={changeable ? moveOptions(pages, page, page.space.name) : []}
          parentId={page.parentId ?? ""}
          trashDays={TRASH_DAYS}
          fresh={query?.new === "1"}
          made={query?.made === "1" ? (live?.canEdit && !folder ? "text" : "title") : undefined}
          inside={insideNodes.length}
          // A doc's text as a file: the version on screen, for anyone who reads it (a mirrored page's lives in git).
          markdownVersion={page.kind === "doc" && !folder && newest && !source ? newest.number : undefined}
          watch={<WatchButton pageId={page.id} viewer={viewer} />}
          narrowItems={<WatchButton pageId={page.id} viewer={viewer} items />}
          menuItems={
            <>
              {folder && changeable && live?.canEdit && <AddTextMenuItem />}
              <TemplateMenuItem pageId={page.id} viewer={viewer} canEdit={changeable} />
              {changeable && !source && <PageKeyMenuItem current={page.key} />}
              {changeable && !source && <PageClassificationMenuItem />}
            </>
          }
        />
        {newest && !folder && <Byline pageId={page.id} version={newest} total={total} file={page.kind === "file"} authors={!!live} />}
        {newest && !folder && <RecordFacts pageKey={page.key} keyEditable={changeable && !source} marks={marks} renditions={renditions} renditionOf={renditionOf} />}
      </PageBand>
      {changeable && !source && <PageKeyDialog pageId={page.id} current={page.key} />}
      {changeable && !source && <PageClassificationDialog pageId={page.id} current={marks} />}
      {page.trashedAt && (
        <div className="lib-banner" role="status">
          <span>
            This page went to the trash {formatRelativeTime(page.trashedAt)}. The trash keeps it until <DayMonth at={new Date(page.trashedAt.getTime() + TRASH_DAYS * 86_400_000)} />, then it is deleted for good.
            {!canEdit && " Someone who can edit this space can restore it."}
          </span>
          {canEdit && <RestoreButton pageId={page.id} title={page.title} />}
        </div>
      )}
      {/* 0094: a page in an archived space still opens, read only; it says why, and where the way back is. */}
      {page.space.archivedAt && !page.trashedAt && (
        <div className="lib-banner" role="note">
          <span>
            {page.space.name} is archived, so this page is read only. <Link href={`/s/${page.space.slug}`}>Open the space</Link> to see who can restore it.
          </span>
        </div>
      )}
      {source && <MirrorSource source={source} />}
      <ChangedSince viewer={viewer} pageId={page.id} seen={seen} />
      {/* H6: the brain's overview of a space for one outside party, refreshed on an editor's ask (queued, never waited on). */}
      {changeable && page.key === OVERVIEW_KEY && page.space.kind === "shared" && forOneParty(page.space) && !(await whyOff(getDb(), viewer.organisationId, "page", page.spaceId)) && (await aiReady("best")) && (
        <div className="lib-banner" role="status">
          <span>The brain keeps this page as calls are filed and versions sent.</span>
          <OverviewRefreshButton spaceId={page.spaceId} />
        </div>
      )}
      {/* Its actions as keys and Ctrl+K rows (S share, E export, A room, H history, N new page, R rename, M move). */}
      {!page.trashedAt && <PageKeys screen="page" pageId={page.id} spaceId={page.spaceId} parentId={page.parentId} canEdit={changeable} favourite={favourite} />}
      {!page.trashedAt && <ProposalsBar pageId={page.id} kind={page.kind} viewer={viewer} />}

      {folder ? (
        // A folder: what it holds is its body.
        <FolderView
          pageId={page.id}
          spaceId={page.spaceId}
          space={page.space}
          title={page.title}
          nodes={insideNodes}
          canEdit={changeable}
          live={changeable && live?.canEdit ? live : null}
          // An empty folder offers the space's other pages to put in it (only a drag in the sidebar did).
          addable={changeable && !insideNodes.length ? pagesForFolder(pages.filter((p) => p.spaceId === page.spaceId).map((p) => ({ id: p.id, parentId: p.parentId, title: p.title, file: p.kind === "file" })), page.id) : []}
        />
      ) : page.kind === "file" ? (
        // A file page (§5.4): its preview, its download and new copies, and its versions with their scans.
        <FileSection pageId={page.id} title={page.title} viewer={viewer} canEdit={canEdit} trashed={!!page.trashedAt} shown={Number(query?.v) || null} />
      ) : page.kind === "doc" ? (
        // A doc reads in the canon's page card, at its own measure, with what it says about itself beside it (owner):
        // "On this page", its properties, the comments when they are open, and its connections, in a sticky
        // column on a wide desk and under the card below 1200px. Live, it is the editor on the collab service, its
        // token minted per connection by /api/collab/token. Who made the version on screen is the head's one line.
        <ReadLayout defaultOpen={(local?.nodes.length ?? 0) > 1 || (linkedFrom?.length ?? 0) > 0} ownToggle={!live} inside={insideNodes.length > 0}>
          <div className={`lib-content-card${live ? " lib-reading-card" : ""}`} data-reading>
            <section aria-label="Page">
              <ReachableScroll />
              {live && newest && <ShowAuthors pageId={page.id} current={newest.number} />}
              {live ? (
                <LivePage
                  {...live}
                  // Its ways to begin, to a person who may edit it: the templates its space offers, and a draft by AI where Ask is offered.
                  starter={live.canEdit ? { templates: starterTemplates, ai: askOn } : undefined}
                  title={page.title}
                  saved={latest?.markdown ? <PageBody markdown={latest.markdown} linksFrom={page.id} title={live.canEdit ? undefined : page.title} /> : undefined}
                  readOnlyWhy={page.trashedAt ? "A page in the trash cannot be changed. Restore it first." : undefined}
                />
              ) : (
                <PageBody markdown={latest?.markdown ?? ""} linksFrom={page.id} title={page.title} />
              )}
            </section>
            <PageThreads pageId={page.id} kind={page.kind} viewer={viewer} live={live !== null} canComment={canComment} trashed={!!page.trashedAt} />
            {changeable && (
              <div className="lib-page-foot lib-card-foot">
                <NewPageInside spaceId={page.spaceId} parentId={page.id} />
              </div>
            )}
          </div>
          <div className="lib-read-aside">
            {/* The comments' column when it is open (components/comments/LiveComments.tsx draws into it), first: it is
                the work in hand. */}
            <div id="lib-read-comments" className="lib-read-comments" />
            <ReadingAside title={page.title} />
            <Connections pageId={page.id} spaceId={page.spaceId} local={local} linkedFrom={linkedFrom ?? []} />
          </div>
        </ReadLayout>
      ) : (
        // An artifact: its own frame, the card's width, its connections under it.
        <div className="lib-content-card">
          <section aria-label="Page">
            <ReachableScroll />
            <ArtifactView pageId={page.id} version={latest} title={page.title} canEdit={changeable && !source} trashed={!!page.trashedAt} />
          </section>
          <PageThreads pageId={page.id} kind={page.kind} viewer={viewer} live={false} canComment={canComment} trashed={!!page.trashedAt} />
          {changeable && (
            <div className="lib-page-foot lib-card-foot">
              <NewPageInside spaceId={page.spaceId} parentId={page.id} />
            </div>
          )}
        </div>
      )}

      {page.kind === "file" && !folder && <PageThreads pageId={page.id} kind={page.kind} viewer={viewer} live={false} canComment={canComment} trashed={!!page.trashedAt} />}

      {page.kind === "file" && !folder && changeable && (
        <div className="lib-page-foot">
          <NewPageInside spaceId={page.spaceId} parentId={page.id} />
        </div>
      )}

      {!folder && insideNodes.length > 0 && (
        <section className="lib-section" aria-labelledby="page-inside">
          <h2 id="page-inside">Pages inside</h2>
          <PageTable label={`Pages in ${page.title}`} nodes={insideNodes} storageKey={`library:space-open:${page.spaceId}`} />
        </section>
      )}

      {page.kind !== "doc" && <Connections pageId={page.id} spaceId={page.spaceId} local={local} linkedFrom={linkedFrom ?? []} wide />}
    </div>
  );
}

/**
 * Its links either way as a graph, with the list of what links here (§7.4): in a doc's aside, the graph over the
 * list; under a file or an artifact (`wide`), side by side.
 */
function Connections({ pageId, spaceId, local, linkedFrom, wide = false }: { pageId: string; spaceId: string; local: Awaited<ReturnType<typeof localGraph>>; linkedFrom: NonNullable<Awaited<ReturnType<typeof backlinks>>>; wide?: boolean }) {
  const section = wide ? "lib-section" : "lib-aside-section";
  const heading = wide ? undefined : "lib-aside-title";
  if (local && local.nodes.length > 1) {
    return (
      <section className={`${section} lib-connections`} aria-labelledby="page-connections">
        <h2 id="page-connections" className={heading}>Connections</h2>
        <div className="lib-connections-grid">
          <LocalGraph pageId={pageId} initial={local} />
          {linkedFrom.length > 0 && (
            <section className="lib-connections-list" aria-labelledby="page-linked-from">
              <h3 id="page-linked-from">Linked from</h3>
              <LinkedFrom links={linkedFrom} spaceId={spaceId} />
            </section>
          )}
        </div>
      </section>
    );
  }
  if (!linkedFrom.length) return null;
  return (
    <section className={section} aria-labelledby="page-linked-from">
      <h2 id="page-linked-from" className={heading}>Linked from</h2>
      <LinkedFrom links={linkedFrom} spaceId={spaceId} />
    </section>
  );
}
