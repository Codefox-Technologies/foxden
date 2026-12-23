import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { enumParam, textParam } from "@codefox/shared/list/params.ts";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { closingDayWords, closingZone } from "@/lib/rooms/closing";
import { roomsEnabled } from "@/lib/rooms/enabled";
import { listRooms } from "@/lib/rooms/rooms";
import { DayMonth } from "@/components/LocalTime";
import { BriefcaseIcon } from "@/components/icons";
import { ShareDocumentsDialog } from "@/components/rooms/ShareDocuments";
import { RestoreRoom } from "@/components/rooms/RestoreRoom";
import { email as mailConfig } from "@/lib/config/env";
import { roomWord } from "@/lib/rooms/builder";
import { StateChip } from "@/components/StateChip";
import styles from "@/components/rooms/rooms.module.css";
import { Person } from "@/packages/brand/react/Avatar";
import { hueFor } from "@/packages/brand/react/person-hues";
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

const STATES = ["draft", "published", "closed"] as const;
const STATE_WORDS = { draft: "Draft", published: "Published", closed: "Closed" } as const;
const STATE_TONE = { draft: "quiet", published: "success", closed: "quiet" } as const;

const wayIn = (r: { access: "named" | "domain" | "open"; allowedDomains: string[] }) => (r.access === "open" ? "Anyone with the link" : r.access === "domain" ? `Anyone at ${r.allowedDomains[0] ?? "one company"}` : "People you name");

export default async function RoomsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  if (!roomsEnabled()) notFound();
  const db = getDb();
  const viewer = viewerOf(user);
  const q = await searchParams;
  const showDeleted = textParam(q.state) === "deleted";
  const all = await listRooms(db, viewer, { deleted: showDeleted });
  const mail = mailConfig() !== null;
  const zone = await closingZone(db, viewer.organisationId);
  const now = new Date();
  const states = new Map(
    await Promise.all(
      all.map(async (r) => [r.id, await roomWord(db, viewer.organisationId, r, now)] as const),
    ),
  );
  const state = showDeleted ? null : enumParam(q.state, STATES);
  const space = textParam(q.space);
  const words = (textParam(q.q) ?? "").toLocaleLowerCase("en-GB");
  const rooms = all.filter((r) => (!state || states.get(r.id) === state) && (!space || r.space.slug === space) && (!words || `${r.name} ${r.space.name}`.toLocaleLowerCase("en-GB").includes(words)));
  const spaces = [...new Map(all.map((r) => [r.space.slug, r.space.name])).entries()];
  const facets: FilterFacet[] = [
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
            <ShareDocumentsDialog start={{ mail }} />
          }
        />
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
          wide
          toolbar={
            <BulkToolbar>
            <form action="/rooms" role="search" aria-label="Search rooms">
              <ToolbarBand label="Rooms">
                <UrlSearch placeholder="Search rooms" aria-label="Search the rooms" autoComplete="off" className="fx-toolbar-grow" data-fx-search />
                <FilterMenu submitOnChange facets={facets} defaultValue={{ state: showDeleted ? "deleted" : (state ?? ""), space: space ?? "" }} />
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
                            {st === "published" && r.expiresAt && <span className="fx-hint">Closes {closingDayWords(r.expiresAt, zone)}</span>}
                          </>
                        )
                      }
                    />
                  </Td>
                  <Td>{r.deletedAt ? <span className="fx-hint">Nobody</span> : st === "published" ? wayIn(r) : <span className="fx-hint">{st === "closed" ? "Nobody: it is closed" : "Not published yet"}</span>}</Td>
                  <Td>{st === "draft" ? <span className="fx-hint">Nobody yet</span> : r.opened ? (r.invitees > r.opened ? `${r.opened} of ${r.invitees} people` : r.opened === 1 ? "1 person" : `${r.opened} people`) : <span className="fx-hint">Nobody yet</span>}</Td>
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
