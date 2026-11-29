import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { enumParam, textParam } from "@codefox/shared/list/params.ts";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { roomsEnabled } from "@/lib/rooms/enabled";
import { listRooms, presetsOf } from "@/lib/rooms/rooms";
import { DayMonth } from "@/components/LocalTime";
import { formatDate } from "@codefox/shared/format";
import { BriefcaseIcon, SettingsIcon } from "@/components/icons";
import { ShareDocumentsDialog } from "@/components/rooms/ShareDocuments";
import { RestoreRoom } from "@/components/rooms/RestoreRoom";
import { email as mailConfig } from "@/lib/config/env";
import { roomReadiness } from "@/lib/rooms/builder";
import { StateChip } from "@/components/StateChip";
import styles from "@/components/rooms/rooms.module.css";
import { Person } from "@/packages/brand/react/Avatar";
import { hueFor } from "@/packages/brand/react/person-hues";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Count, ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { PageBand } from "@/components/shell/PageBand";
import { Crumbs } from "@/components/shell/Crumbs";
import { UrlSearch } from "@/components/shell/UrlSearch";
import { RoomsBulk } from "@/components/rooms/RoomsBulk";
import { BulkPick, BulkPickAll, BulkToolbar } from "@/components/bulk/Bulk";

export const metadata: Metadata = { title: "Rooms" };

/** The three states a person reads: a room ready to publish is still a draft. */
const STATES = ["draft", "published", "closed"] as const;
const STATE_WORDS = { draft: "Draft", published: "Published", closed: "Closed" } as const;
const STATE_TONE = { draft: "quiet", published: "success", closed: "quiet" } as const;

/** How people get in, in a few words, for a published room. */
const wayIn = (r: { access: "named" | "domain" | "open"; allowedDomains: string[] }) => (r.access === "open" ? "Anyone with the link" : r.access === "domain" ? `Anyone at ${r.allowedDomains[0] ?? "one company"}` : "People you name");

/**
 * The rooms: every room this person may see, newest first. Each row says
 * what the room is at a glance: its name and where its pages come from, whether it is published and how people get
 * in, how many of them opened it, and what is waiting on its owner (questions, people asking to be let in). A
 * collection in den canon v9 (4.1, 7.4): one card, its toolbar band, its header row, a compact row a room.
 */
export default async function RoomsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  if (!roomsEnabled()) notFound();
  const db = getDb();
  const viewer = viewerOf(user);
  const q = await searchParams;
  // Deleted rooms are their own list (rooms redesign §8): nothing opens them but Restore.
  const showDeleted = textParam(q.state) === "deleted";
  const all = await listRooms(db, viewer, { deleted: showDeleted });
  const presets = await presetsOf(db, viewer.organisationId);
  const mail = mailConfig() !== null;
  const now = new Date();
  const states = new Map(
    await Promise.all(
      all.map(async (r) => {
        const { state } = await roomReadiness(db, { id: r.id, organisationId: viewer.organisationId, expiresAt: r.expiresAt }, now);
        // A room an agent holds does nothing until a person publishes it: a draft, whatever else is true of it.
        return [r.id, r.held ? "draft" : state === "shared" ? "published" : state === "closed" ? "closed" : "draft"] as const;
      }),
    ),
  );
  const kind = enumParam(q.kind, presets.map((p) => p.kind));
  const state = showDeleted ? null : enumParam(q.state, STATES);
  const space = textParam(q.space);
  const words = (textParam(q.q) ?? "").toLocaleLowerCase("en-GB");
  const rooms = all.filter((r) => (!kind || r.preset === kind) && (!state || states.get(r.id) === state) && (!space || r.space.slug === space) && (!words || `${r.name} ${r.space.name}`.toLocaleLowerCase("en-GB").includes(words)));
  const spaces = [...new Map(all.map((r) => [r.space.slug, r.space.name])).entries()];
  const facets: FilterFacet[] = [
    // Every type a room here was made as, hidden ones too, and the ones on offer.
    { name: "kind", label: "Type", options: presets.filter((p) => !p.hidden || all.some((r) => r.preset === p.kind)).map((p) => ({ value: p.kind, label: p.name })) },
    { name: "state", label: "State", options: [...STATES.map((v) => ({ value: v, label: STATE_WORDS[v] })), { value: "deleted", label: "Deleted" }] },
    { name: "space", label: "Space", options: spaces.map(([value, label]) => ({ value, label })) },
  ];
  return (
    <div className={styles.page}>
      <Crumbs items={[{ label: "Rooms" }]} />
      <PageBand flush>
        <PageHeader
          title="Rooms"
          description="A room is a page you share with people outside your company: your pages, their link, and you see who read what."
          actions={
            <>
              {user.role === "admin" && (
                <Link className={buttonClass()} href="/settings/room-types">
                  <SettingsIcon />
                  Room types
                </Link>
              )}
              <ShareDocumentsDialog start={{ mail }} />
            </>
          }
        />
        {/* The scope line (den canon v9, 4.4): which rooms the list counts (listRooms' rule). */}
        <p className="lib-scope">
          <BriefcaseIcon size={14} />
          <span className="lib-part">
            <b>{showDeleted ? "Deleted rooms" : "Every room you can see"}</b>
          </span>
          <span className="lib-part">in the spaces you can edit, and the rooms you made</span>
        </p>
      </PageBand>
      {all.length || showDeleted ? (
        <RoomsBulk deletable={showDeleted ? [] : rooms.filter((r) => r.manage).map((r) => ({ id: r.id, name: r.name }))}>
        <Table
          caption="Rooms"
          layout="fixed"
          density="compact"
          stack
          // The room's name is pinned and keeps its width: where the six columns do not fit (a tablet, a laptop with
          // the rail open), the others scroll beside it inside the table, instead of squeezing the name to nothing.
          wide
          toolbar={
            <BulkToolbar>
            <form action="/rooms" role="search" aria-label="Search rooms">
              <ToolbarBand label="Rooms">
                <UrlSearch placeholder="Search rooms" aria-label="Search the rooms" autoComplete="off" className="fx-toolbar-grow" data-fx-search />
                <FilterMenu submitOnChange facets={facets} defaultValue={{ kind: kind ?? "", state: showDeleted ? "deleted" : (state ?? ""), space: space ?? "" }} />
                <span className="fx-toolbar-note">
                  {rooms.length < all.length ? (
                    <>
                      <Count>{rooms.length}</Count> of {all.length} {all.length === 1 ? "room" : "rooms"}
                    </>
                  ) : (
                    <>
                      <Count>{rooms.length}</Count> {rooms.length === 1 ? "room" : "rooms"}
                    </>
                  )}
                </span>
              </ToolbarBand>
            </form>
            </BulkToolbar>
          }
        >
          <THead>
            <Tr>
              <Th width={300}>
                <BulkPickAll label="Select every room" />
                Room
              </Th>
              <Th width={200}>Who can open it</Th>
              <Th width={130}>Opened by</Th>
              <Th width={130}>Waiting on you</Th>
              <Th width={150}>Owner</Th>
              <Th width={80}>Made</Th>
            </Tr>
          </THead>
          <TBody>
            {rooms.length === 0 && <TableEmpty columns={6} filtered title="No room matches" hint="Clear a filter to see more." />}
            {rooms.map((r) => {
              const st = states.get(r.id) ?? "draft";
              return (
                <Tr key={r.id} href={r.deletedAt ? undefined : `/rooms/${r.id}`}>
                  <Td>
                    <IdentCell
                      pick={<BulkPick id={r.id} name={r.name} />}
                      title={r.deletedAt ? <span>{r.name}</span> : <Link href={`/rooms/${r.id}`}>{r.name}</Link>}
                      titleText={r.name}
                      sub={
                        <>
                          {r.items === 1 ? "1 page" : `${r.items} pages`} from{" "}
                          <Link className={styles.quietLink} href={`/s/${r.space.slug}`}>
                            {r.space.name}
                          </Link>
                        </>
                      }
                      mark={
                        r.deletedAt ? (
                          <>
                            <StateChip state="quiet">Deleted</StateChip>
                            {r.manage && <RestoreRoom roomId={r.id} roomName={r.name} />}
                          </>
                        ) : (
                          <>
                            <StateChip state={STATE_TONE[st]}>{STATE_WORDS[st]}</StateChip>
                            {st === "published" && r.expiresAt && <span className="fx-hint">Closes {formatDate(r.expiresAt)}</span>}
                          </>
                        )
                      }
                    />
                  </Td>
                  <Td>{r.deletedAt ? <span className="fx-hint">Nobody</span> : st === "published" ? wayIn(r) : <span className="fx-hint">{st === "closed" ? "Nobody: it is closed" : "Not published yet"}</span>}</Td>
                  <Td>{st === "draft" ? <span className="fx-hint">Nobody yet</span> : r.opened ? (r.invitees > r.opened ? `${r.opened} of ${r.invitees} people` : r.opened === 1 ? "1 person" : `${r.opened} people`) : <span className="fx-hint">Nobody yet</span>}</Td>
                  {/* Questions and asks to be let in both wait ("1 waiting"), and a room an agent prepared waits to be published (readiness L75). */}
                  <Td>{r.deletedAt ? null : r.waiting > 0 ? <StateChip state="attention">{`${r.waiting} waiting`}</StateChip> : r.held && r.manage ? <StateChip state="attention">To check and publish</StateChip> : null}</Td>
                  <Td>
                    <Person name={r.owner} size="xs" hue={hueFor(r.ownerId)} />
                  </Td>
                  <Td>
                    <DayMonth at={r.createdAt} />
                  </Td>
                </Tr>
              );
            })}
          </TBody>
        </Table>
        </RoomsBulk>
      ) : (
        <div className={styles.empty}>
          <EmptyState
            moment="empty"
            title="No rooms yet"
            hint="A room is a page you share with people outside your company. Tick your documents, publish, send one link, and see who read what."
            action={<ShareDocumentsDialog start={{ mail }} />}
          />
        </div>
      )}
    </div>
  );
}
