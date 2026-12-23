import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { formatRelativeTime } from "@codefox/shared/format";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { canEditLive } from "@/lib/collab/page-token";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { closedLinksIn } from "@/lib/links/closed";
import { backlinks } from "@/lib/links/queries";
import { pageSource, type PageSource } from "@/lib/mirror/source";
import { pageFacts, pagesInside } from "@/lib/pages/overview";
import { recordVisit } from "@/lib/pages/personal";
import { breadcrumbs, getPage, isFavourite, latestVersion, pageHistory, spacePages, TRASH_DAYS, type VersionRow } from "@/lib/pages/queries";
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
import { PageClassificationChange, PageClassificationDialog, PageClassificationMenuItem } from "@/components/pages/PageClassification";
import { classificationsOf, classificationWords, keptFromRooms, NOT_MARKED, type Classification } from "@/lib/pages/classification";
import { ArtifactView } from "@/components/artifacts/ArtifactView";
import { ChangedSince } from "@/components/history/ChangedSince";
import { PageBody } from "@/components/pages/PageBody";
import { ReachableScroll } from "@/components/pages/ReachableScroll";
import { ReadingAside } from "@/components/pages/ReadingAside";
import { NewPageInside, PageHead, RestoreButton } from "@/components/pages/PageControls";
import { LinkedFrom } from "@/components/links/LinkedFrom";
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
import { PageFrame, ReadLayout } from "@/components/pages/ReadLayout";
import { versionCount } from "@/lib/history/history";
import { subtitleOf } from "@/lib/pages/subtitle";
import { DayMonth } from "@/components/LocalTime";
import { StateChip } from "@/components/StateChip";
import { Person } from "@/packages/brand/react/Avatar";
import { LocalTime } from "@/packages/brand/react/LocalTime";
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

/** A folder is not a record, so it has none. */
function Byline({ pageId, version, total, file = false }: { pageId: string; version: VersionRow; total: number; file?: boolean }) {
  const by = madeBy(version);
  const made = file && by.label === "Edited by" ? { ...by, label: "Uploaded by" } : by;
  return (
    <p className="lib-scope lib-byline">
      <span className="lib-part">
        {made.label} {made.who.length === 1 ? <Person name={made.who[0]} size="xs" /> : made.who.join(", ") || "someone"}
      </span>
      <span className="lib-part"><LocalTime at={version.createdAt} format="relative" /></span>
      <span className="lib-part">{total === version.number ? `Version ${version.number}` : total === 1 ? `Version ${version.number}, the only one kept` : `Version ${version.number}, ${total} kept`}</span>
      <span id="lib-pdf-status" className="lib-part" role="status" />
      <span className="lib-part"><Link className="lib-touch-link" href={`/p/${pageId}/history`}>History</Link></span>
    </p>
  );
}

function RecordFacts({ canMark, marks, renditions, renditionOf }: { canMark: boolean; marks: Classification; renditions: RenditionRef[]; renditionOf: { id: string; title: string } | null }) {
  const marked = classificationWords(marks);
  const items = [
    ...(marked ? [{ key: "marked", label: "Marked", value: marked, sub: <>{keptFromRooms(marks) ? "No room shows it." : "Rooms may show it."}{canMark && <> <PageClassificationChange /></>}</> }] : []),
    ...(renditions.length ? [{ key: "renditions", label: "Also as", value: <RenditionLinks renditions={renditions} /> }] : []),
    ...(renditionOf ? [{ key: "rendition-of", label: "A rendition of", value: <Link className="lib-touch-link" href={`/p/${renditionOf.id}`}>{renditionOf.title}</Link> }] : []),
  ];
  return items.length ? <FactsStrip className="lib-provenance" aria-label="About this page" items={items} /> : null;
}

/**
 * Missing and unreadable are the same 404. A trashed page still opens, and offers Restore to an editor. A
 * mirrored page is drawn from its latest version, with nothing to change.
 */
export default async function PageView({ params, searchParams }: Params) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const page = await getPage(getDb(), viewer, (await params).id);
  if (!page) notFound();
  const canEdit = canEditPages(page.space);
  const source = page.space.kind === "mirrored" ? await pageSource(getDb(), page.id) : null;
  const spaceHref = `/s/${page.space.slug}`;
  const [crumbs, latest, history, favourite, linkedFrom, facts, inside, collaboration, marks, renditions, renditionOf] = await Promise.all([
    breadcrumbs(getDb(), page),
    latestVersion(getDb(), page.id),
    pageHistory(getDb(), viewer, page.id, { limit: 1 }),
    isFavourite(getDb(), viewer, page.id),
    backlinks(getDb(), viewer, page.id),
    pageFacts(getDb(), viewer, [page.id]),
    pagesInside(getDb(), viewer, page),
    spaceCollaboration(getDb(), page.spaceId),
    classificationsOf(getDb(), viewer.organisationId, [page.id]).then((m) => m.get(page.id) ?? NOT_MARKED),
    page.kind === "doc" ? renditionsOf(getDb(), viewer, [page.id]).then((m) => m.get(page.id) ?? []) : Promise.resolve([]),
    page.kind === "file" ? documentOf(getDb(), viewer, page.id) : Promise.resolve(null),
  ]);
  const closed = page.kind === "doc" ? await closedLinksIn(getDb(), viewer, latest?.markdown) : [];
  const seen = page.trashedAt ? null : await recordVisit(getDb(), viewer, page.id);
  const query = await searchParams;
  const folder = facts.get(page.id)?.folder ?? false;
  const total = folder ? 0 : await versionCount(getDb(), viewer.organisationId, page.id);
  const newest = history?.[0];

  const changeable = canEdit && !page.trashedAt;
  const together = collaboration ?? COLLABORATION_DEFAULTS;
  const canComment = !page.trashedAt && allowedFrom(together.commentsFrom, page.space.right);
  const canSuggest = !page.trashedAt && !source && page.kind === "doc" && allowedFrom(together.suggestionsFrom, page.space.right);
  const insideNodes = treeNodes(inside);
  const live = page.kind === "doc" && !source
    ? { pageId: page.id, user: { name: user.name, id: user.id }, canEdit: canEditLive(page), space: { name: page.space.name, href: spaceHref }, collabUrl: env().COLLAB_URL, canComment, canSuggest }
    : null;
  const docColumn = page.kind === "doc" && !folder;
  const detailsOpen = (linkedFrom?.length ?? 0) > 0;

  return (
    <PageFrame pageId={page.id} column={docColumn} docked={docColumn && detailsOpen} className="lib-page lib-page-view lib-wide lib-record">
      <PageHead
          crumbs={<Crumbs items={pageCrumbs(page, crumbs)} />}
          subtitle={page.kind === "doc" && !folder ? subtitleOf(latest?.markdown) : folder ? <FolderSentence nodes={insideNodes} /> : null}
          extra={page.trashedAt ? null : folder ? (changeable ? <AddPages spaceId={page.spaceId} parentId={page.id} primaryLast /> : null) : <PageActions pageId={page.id} title={page.title} kind={page.kind} canEdit={changeable} markdown={page.kind === "doc" && !!newest && !source} />}
          history={false}
          state={page.trashedAt ? <StateChip state="danger">In the trash</StateChip> : undefined}
          pageId={page.id}
          title={page.title}
          canEdit={changeable}
          actions={!page.trashedAt}
          favourite={favourite}
          spaceHref={spaceHref}
          trashDays={TRASH_DAYS}
          fresh={query?.new === "1"}
          made={query?.made === "1" ? (live?.canEdit && !folder ? "text" : "title") : undefined}
          inside={insideNodes.length}
          watch={<WatchButton pageId={page.id} viewer={viewer} />}
          narrowItems={<WatchButton pageId={page.id} viewer={viewer} items />}
          menuItems={
            <>
              {folder && changeable && live?.canEdit && <AddTextMenuItem />}
              <TemplateMenuItem pageId={page.id} viewer={viewer} canEdit={changeable} />
              {changeable && !source && <PageClassificationMenuItem />}
            </>
          }
        >
        {!newest && !folder && <span id="lib-pdf-status" className="fx-hint" role="status" />}
        {newest && !folder && <Byline pageId={page.id} version={newest} total={total} file={page.kind === "file"} />}
        {newest && !folder && <RecordFacts canMark={changeable && !source} marks={marks} renditions={renditions} renditionOf={renditionOf} />}
      </PageHead>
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
      {page.space.archivedAt && !page.trashedAt && (
        <div className="lib-banner" role="note">
          <span>
            {page.space.name} is archived, so this page is read only. <Link href={`/s/${page.space.slug}`}>Open the space</Link> to see who can restore it.
          </span>
        </div>
      )}
      {source && <MirrorSource source={source} />}
      <ChangedSince viewer={viewer} pageId={page.id} seen={seen} />
      {changeable && page.key === OVERVIEW_KEY && page.space.kind === "shared" && forOneParty(page.space) && !(await whyOff(getDb(), viewer.organisationId, "page", page.spaceId)) && (await aiReady("best")) && (
        <div className="lib-banner" role="status">
          <span>The brain keeps this page as calls are filed and versions sent.</span>
          <OverviewRefreshButton spaceId={page.spaceId} />
        </div>
      )}
      {!page.trashedAt && <PageKeys screen="page" pageId={page.id} spaceId={page.spaceId} parentId={page.parentId} canEdit={changeable} favourite={favourite} />}
      {!page.trashedAt && <ProposalsBar pageId={page.id} kind={page.kind} viewer={viewer} />}

      {folder ? (
        <FolderView
          pageId={page.id}
          spaceId={page.spaceId}
          space={page.space}
          title={page.title}
          nodes={insideNodes}
          canEdit={changeable}
          live={changeable && live?.canEdit ? live : null}
          addable={changeable && !insideNodes.length ? pagesForFolder((await spacePages(getDb(), viewer, page.spaceId)).map((p) => ({ id: p.id, parentId: p.parentId, title: p.title, file: p.kind === "file" })), page.id) : []}
        />
      ) : page.kind === "file" ? (
        <FileSection pageId={page.id} title={page.title} viewer={viewer} canEdit={canEdit} trashed={!!page.trashedAt} shown={Number(query?.v) || null} />
      ) : page.kind === "doc" ? (
        <ReadLayout defaultOpen={detailsOpen} ownToggle={!live} inside={insideNodes.length > 0}>
          <div className={`lib-content-card${live ? " lib-reading-card" : ""}`} data-reading>
            <section aria-label="Page">
              <ReachableScroll />
              {live ? (
                <LivePage
                  {...live}
                  closed={closed}
                  starter={live.canEdit}
                  title={page.title}
                  saved={latest?.markdown ? <PageBody markdown={latest.markdown} linksFrom={page.id} closed={closed} title={live.canEdit ? undefined : page.title} /> : undefined}
                  readOnlyWhy={page.trashedAt ? "A page in the trash cannot be changed. Restore it first." : undefined}
                />
              ) : (
                <PageBody markdown={latest?.markdown ?? ""} linksFrom={page.id} closed={closed} title={page.title} />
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
            <div id="lib-read-comments" className="lib-read-comments" />
            <ReadingAside title={page.title} closed={closed} />
            <Links spaceId={page.spaceId} linkedFrom={linkedFrom ?? []} />
          </div>
        </ReadLayout>
      ) : (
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

      {page.kind !== "doc" && <Links spaceId={page.spaceId} linkedFrom={linkedFrom ?? []} wide />}
    </PageFrame>
  );
}

function Links({ spaceId, linkedFrom, wide = false }: { spaceId: string; linkedFrom: NonNullable<Awaited<ReturnType<typeof backlinks>>>; wide?: boolean }) {
  if (!linkedFrom.length) return null;
  return (
    <section className={wide ? "lib-section" : "lib-aside-section"} aria-labelledby="page-linked-from">
      <h2 id="page-linked-from" className={wide ? undefined : "lib-aside-title"}>Linked from</h2>
      <LinkedFrom links={linkedFrom} spaceId={spaceId} />
    </section>
  );
}
