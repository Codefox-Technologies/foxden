import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { deletedSpaces } from "@/lib/spaces/lifecycle";
import { askOffered } from "@/lib/ask/limits";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { unresolvedLinks } from "@/lib/links/queries";
import { spaceTree } from "@/lib/pages/overview";
import { canEditPages, getSpace } from "@/lib/spaces/access";
import { moveTargets } from "@/lib/spaces/move-targets";
import { TRASH_DAYS } from "@/lib/pages/queries";
import { AskBox } from "@/components/ask/AskBox";
import { spaceGroupWords, spaceKindWords } from "@/components/spaces/type-words";
import { CreateLinkedPage } from "@/components/links/CreateLinkedPage";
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
import { Constellation } from "@/components/graph/Constellation";
import { email as mailConfig, env } from "@/lib/config/env";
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
import { WaitingLine } from "@/components/waiting/WaitingLine";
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

/** The head's sentence, in the counts the table below holds: how many pages, and when anything last changed. */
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

/**
 * A space, as den canon v9's collection: its head (the title, what it holds in figures, who can open it and
 * as of when), and its pages as one dense table under the list's toolbar band (PageList: a search that narrows
 * the table as you type, Filter by kind and by when, the count), each folder unfolding in place (ruling C), with its
 * constellation under it. Watch and Ask, scoped to the space wherever Ask is
 * offered (§13.2), sit among its actions. Missing and unreadable are one 404.
 */
export default async function SpacePage({ params, searchParams }: Params) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const { slug } = await params;
  const space = await getSpace(getDb(), viewer, { slug });
  if (!space) {
    // A space deleted within its days, opened at its address by someone who may restore it, leads to Deleted spaces,
    // where its Restore is (its manager got "nothing at this address"). Anyone else's answer is unchanged.
    if ((await deletedSpaces(getDb(), viewer)).some((s) => s.slug === slug)) redirect("/spaces?view=deleted");
    notFound();
  }
  // Asked by an address it had before its managers changed it (0094): on to the one it has now.
  if (space.slug !== slug) redirect(`/s/${space.slug}`);
  const made = (await searchParams).made === "1";
  const [rows, unresolved, ask, readByAsk, pinned, others, proposed] = await Promise.all([
    spaceTree(getDb(), viewer, space.id),
    unresolvedLinks(getDb(), viewer, space.id),
    askOffered(getDb(), viewer.organisationId),
    askReads(getDb(), space.id),
    isPinned(getDb(), viewer, space.id),
    canEditPages(space) ? moveTargets(getDb(), viewer, space.id) : [],
    waitingPageProposals(getDb(), viewer, space.id),
  ]);
  const canEdit = canEditPages(space);
  const mirrored = space.kind === "mirrored";
  // A space for one party offers its briefing (B4) to its editors, while briefings run here: it starts a run that writes.
  const briefable = forOneParty(space) && canEditPages(space) && !(await whyOff(getDb(), viewer.organisationId, "brief", space.id)) && (await brainMayAct(getDb(), viewer.organisationId));
  // Said only where it tells the person something: a personal space is theirs, and a mirror says it is read only below.
  const access = space.kind === "personal" ? null : WHO_CAN_OPEN[space.visibility].replace(/\.$/, "");
  const archived = !!space.archivedAt;
  // Its managers, by the right they hold: an archived space's still restore or delete it.
  const closes = space.kind !== "personal" && space.heldRight === "manage";
  const readOnly = !canEdit && !mirrored && !archived;
  const nodes = treeNodes(rows);
  const top = topRows(nodes);
  return (
    <div className="lib-page lib-wide">
      {/* Where it sits (den canon v9, 4.1): its type's collection, then the space. A personal space has no type, so no trail. */}
      <Crumbs items={space.type ? [{ label: space.type.plural, href: `/spaces/${space.type.key}` }, { label: space.name }] : [{ label: space.name }]} />
      {/* A collection's head (den canon v9, 4.1, 4.4): the title, the sentence its figures say, then the scope line. */}
      <PageBand>
        <PageHeader
          title={space.name}
          description={rows.length ? <SpaceFigures rows={rows} top={top} /> : "No pages yet."}
          actions={
            <>
              {ask && !archived && <AskBox space={{ id: space.id, name: space.name }} offWords={readByAsk === false ? ASK_READS_OFF_WORDS : null} />}
              {briefable && <BriefMeButton spaceId={space.id} slug={space.slug} />}
              {readOnly && <AskForAccess spaceId={space.id} />}
              {/* Rooms are how a space is shared outside the company: one press makes a room with the whole space in it. */}
              {canEdit && !mirrored && roomsEnabled() && holdsRooms(space) && <ShareSpace spaceId={space.id} spaceName={space.name} mail={mailConfig() !== null} />}
              {!archived && <WatchSpaceButton spaceId={space.id} viewer={viewer} />}
              {/* A capped type's section shows what each person pinned first (0043): the pin is in More, and on its type's page. */}
              <SpaceActions
                spaceId={space.id}
                slug={space.slug}
                canEdit={canEdit}
                pin={space.type?.railCap != null && !archived ? { pinned } : undefined}
                closing={closes ? { name: space.name, typePlural: space.type?.plural ?? null, archived, afterDelete: space.type ? `/spaces/${space.type.key}` : "/spaces", trashDays: TRASH_DAYS } : undefined}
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
          <WaitingLine viewer={viewer} space={space} as="part" />
        </p>
      </PageBand>
      {archived && <ArchivedBanner spaceId={space.id} name={space.name} slug={space.slug} canRestore={closes} />}
      {made && <NewSpaceWelcome name={space.name} group={space.type?.plural ?? null} pinned={pinned} />}
      {/* N makes a page at the top of the space, and Ctrl+K offers it. */}
      <PageKeys screen="space" spaceId={space.id} spaceName={space.name} canEdit={canEdit && !mirrored} />
      {mirrored && (
        <div className="lib-banner" role="note">
          <span>From git: these docs live in git and are read only here. <Link href={`/s/${space.slug}/settings/behaviour#space-mirror`}>What it follows</Link>.</span>
        </div>
      )}
      <section className="lib-section" aria-labelledby="space-pages">
        <h2 id="space-pages" className="fx-sr-only">Pages</h2>
        {rows.length ? (
          // The collection's one card (den canon v9, 7.4): the toolbar band, then the table that owns the width.
          <PageList
            label={`Pages in ${space.name}`}
            place={space.name}
            space={{ name: space.name, slug: space.slug }}
            nodes={nodes}
            storageKey={`library:space-open:${space.id}`}
            // Bulk select where the person may change the pages; where they may move them, as the move screen lists them.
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
          // An empty space starts here: the two ways most first pages arrive, as buttons where the eye already is.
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
                <Link className="fx-btn" href={`/s/${space.slug}/settings/behaviour#space-mirror`}>See what it follows</Link>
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
      {/* Pages an AI proposed here (0060), waiting for a person to accept them into the tree. */}
      {proposed && proposed.length > 0 && <ProposedPages slug={space.slug} proposals={proposed} canReview={canEdit && !mirrored} />}
      {/* The space as a constellation, under its pages: its hubs, its branches, what changed this week (§7.4). */}
      {rows.length > 0 && !archived && (
        <div className="lib-section">
          <Constellation space={space.slug} label={`${space.name} as a graph`} clusterAt={env().LIBRARY_GRAPH_CLUSTER_AT} />
        </div>
      )}
      {unresolved && unresolved.length > 0 && (
        <section className="lib-section" aria-labelledby="space-unresolved">
          <h2 id="space-unresolved">Linked, not written yet</h2>
          <ul className="lib-list">
            {unresolved.map((u) => (
              <li key={`${u.space.id}:${u.title}`}>
                <span className="lib-unresolved">{u.title}</span>
                <span className="lib-meta">
                  {u.space.id !== space.id && `in ${u.space.name} · `}linked from {u.from.map((f) => f.page.title).filter((t, i, all) => all.indexOf(t) === i).join(", ")}
                </span>
                {u.canCreate && <CreateLinkedPage spaceId={u.space.id} title={u.title} />}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
