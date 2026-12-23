import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { deletedSpaces } from "@/lib/spaces/lifecycle";
import { askOffered } from "@/lib/ask/limits";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { spaceTree } from "@/lib/pages/overview";
import { canEditPages, getSpace } from "@/lib/spaces/access";
import { moveTargets } from "@/lib/spaces/move-targets";
import { TRASH_DAYS } from "@/lib/pages/queries";
import { AskBox } from "@/components/ask/AskBox";
import { spaceGroupWords, spaceKindWords } from "@/components/spaces/type-words";
import { LockIcon, PeopleIcon } from "@/components/icons";
import { WHO_CAN_OPEN } from "@/components/spaces/access-words";
import { AskForAccess } from "@/components/spaces/AskForAccess";
import { SpaceActions } from "@/components/spaces/SpaceActions";
import { ArchivedBanner } from "@/components/spaces/SpaceClosing";
import { NewSpaceWelcome } from "@/components/spaces/NewSpaceWelcome";
import { PageKeys } from "@/components/pages/PageKeys";
import { WatchSpaceButton } from "@/components/watches/WatchSpaceButton";
import { treeNodes } from "./tree-nodes";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { email as mailConfig } from "@/lib/config/env";
import { askReads, ASK_READS_OFF_WORDS } from "@/lib/suite/settings";
import { PageBand } from "@/components/shell/PageBand";
import { DayMonth } from "@/components/LocalTime";
import { Crumbs } from "@/components/shell/Crumbs";
import { topRows, type SpaceRow } from "@/components/spaces/SpacePages";
import { PageList } from "@/components/spaces/PageList";
import { SpaceRooms } from "@/components/rooms/SpaceRooms";
import { ShareSpace } from "@/components/rooms/ShareSpace";
import { roomsEnabled } from "@/lib/rooms/enabled";
import { isPinned } from "@/lib/spaces/pins";
import { waitingPageProposals } from "@/lib/proposals/new-page";
import { ProposedPages } from "@/components/proposals/ProposedPages";
import { BriefMeButton } from "@/components/brain/BriefMe";
import { brainMayAct } from "@/lib/brain/identity";
import { whyOff } from "@/lib/brain/settings";
import { forOneParty, holdsRooms } from "@/lib/spaces/types";
import { UploadFile } from "@/components/files/UploadFile";
import { NewPageDialog } from "@/components/pages/NewPageForm";

type Params = { params: Promise<{ slug: string }>; searchParams: Promise<{ made?: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const user = await requirePageUser();
  const space = await getSpace(getDb(), viewerOf(user), { slug: (await params).slug });
  return { title: space?.name ?? "Not found" };
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function SpaceFigures({ rows, top }: { rows: Array<{ kind: string }>; top: SpaceRow[] }) {
  const last = top.map((r) => r.node.changedAt).filter((d): d is string => !!d).sort().pop();
  return (
    <>
      {count(rows.length, "page", "pages")}
      {last ? (
        <>
          , last changed <DayMonth at={last} />.
        </>
      ) : (
        "."
      )}
    </>
  );
}

/** Missing and unreadable are one 404. */
export default async function SpacePage({ params, searchParams }: Params) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const { slug } = await params;
  const space = await getSpace(getDb(), viewer, { slug });
  if (!space) {
    // A deleted space leads someone who may restore it to Trash. Anyone else gets the usual 404.
    if ((await deletedSpaces(getDb(), viewer)).some((s) => s.slug === slug)) redirect("/trash");
    notFound();
  }
  if (space.slug !== slug) redirect(`/s/${space.slug}`);
  const made = (await searchParams).made === "1";
  const [rows, ask, readByAsk, pinned, others, proposed] = await Promise.all([
    spaceTree(getDb(), viewer, space.id),
    askOffered(getDb(), viewer.organisationId),
    askReads(getDb(), space.id),
    isPinned(getDb(), viewer, space.id),
    canEditPages(space) ? moveTargets(getDb(), viewer, space.id) : [],
    waitingPageProposals(getDb(), viewer, space.id),
  ]);
  const canEdit = canEditPages(space);
  const mirrored = space.kind === "mirrored";
  const briefable = forOneParty(space) && canEditPages(space) && !(await whyOff(getDb(), viewer.organisationId, "brief", space.id)) && (await brainMayAct(getDb(), viewer.organisationId));
  const access = space.kind === "personal" ? null : WHO_CAN_OPEN[space.visibility].replace(/\.$/, "");
  const archived = !!space.archivedAt;
  // Its managers, by the right they hold: an archived space's still restore or delete it.
  const closes = space.kind !== "personal" && space.heldRight === "manage";
  const readOnly = !canEdit && !mirrored && !archived;
  const nodes = treeNodes(rows);
  const top = topRows(nodes);
  return (
    <div className="lib-page lib-wide">
      <Crumbs items={space.type ? [{ label: space.type.plural, href: `/spaces?type=${space.type.key}` }, { label: space.name }] : [{ label: space.name }]} />
      <PageBand>
        <PageHeader
          title={space.name}
          description={rows.length ? <SpaceFigures rows={rows} top={top} /> : "No pages yet."}
          actions={
            <>
              {ask && !archived && <AskBox space={{ id: space.id, name: space.name }} offWords={readByAsk === false ? ASK_READS_OFF_WORDS : null} />}
              {briefable && <BriefMeButton spaceId={space.id} />}
              {readOnly && <AskForAccess spaceId={space.id} />}
              {canEdit && !mirrored && roomsEnabled() && holdsRooms(space) && <ShareSpace spaceId={space.id} spaceName={space.name} mail={mailConfig() !== null} />}
              {!archived && <WatchSpaceButton spaceId={space.id} viewer={viewer} />}
              <SpaceActions
                spaceId={space.id}
                slug={space.slug}
                canEdit={canEdit}
                pin={space.type?.railCap != null && !archived ? { pinned } : undefined}
                closing={closes ? { name: space.name, typePlural: space.type?.plural ?? null, archived, afterDelete: space.type ? `/spaces?type=${space.type.key}` : "/spaces", trashDays: TRASH_DAYS } : undefined}
              />
            </>
          }
        />
        <p className="lib-scope">
          {space.visibility === "org" || space.kind === "personal" ? <PeopleIcon size={14} /> : <LockIcon />}
          <span className="lib-part">
            {spaceKindWords(space)}
            {access && `: ${access.charAt(0).toLowerCase()}${access.slice(1)}`}
          </span>
          {readOnly && <span className="lib-part">You can read it, not edit it.</span>}
          <SpaceRooms spaceId={space.id} viewer={viewer} />
        </p>
      </PageBand>
      {archived && <ArchivedBanner spaceId={space.id} name={space.name} slug={space.slug} canRestore={closes} />}
      {made && <NewSpaceWelcome name={space.name} group={space.type?.plural ?? null} pinned={pinned} />}
      <PageKeys screen="space" spaceId={space.id} spaceName={space.name} canEdit={canEdit && !mirrored} />
      {mirrored && (
        <div className="lib-banner" role="note">
          <span>From git: these docs live in git and are read only here. <Link href={`/s/${space.slug}/settings#space-mirror`}>What it follows</Link>.</span>
        </div>
      )}
      <section className="lib-section" aria-labelledby="space-pages">
        <h2 id="space-pages" className="fx-sr-only">Pages</h2>
        {rows.length ? (
          <PageList
            label={`Pages in ${space.name}`}
            place={space.name}
            space={{ name: space.name, slug: space.slug }}
            nodes={nodes}
            storageKey={`library:space-open:${space.id}`}
            bulk={
              canEdit && !mirrored
                ? {
                    spaceId: space.id,
                    trashDays: TRASH_DAYS,
                    moveTo: others.map(({ space: s, audience }) => ({ id: s.id, name: s.name, group: spaceGroupWords(s), audience })),
                  }
                : undefined
            }
          />
        ) : (
          <EmptyState
            bare
            headingLevel={3}
            title={mirrored ? "Nothing copied from git yet" : "Nothing here yet"}
            hint={
              mirrored
                ? "Its pages arrive once it follows a repository."
                : canEdit
                  ? "Write the first page, or bring in files you already have."
                  : archived
                    ? "Nothing was written here before it was archived."
                    : "Nobody has written anything here yet. Ask to edit if you have something to add."
            }
            action={
              mirrored ? (
                <Link className="fx-btn" href={`/s/${space.slug}/settings#space-mirror`}>See what it follows</Link>
              ) : canEdit ? (
                <span className="lib-empty-actions">
                  <UploadFile label="Upload a file" spaceId={space.id} variant="secondary" icon />
                  <NewPageDialog spaceId={space.id} triggerLabel="Write the first page" />
                </span>
              ) : undefined
            }
          />
        )}
      </section>
      {proposed && proposed.length > 0 && <ProposedPages slug={space.slug} proposals={proposed} canReview={canEdit && !mirrored} />}
    </div>
  );
}
