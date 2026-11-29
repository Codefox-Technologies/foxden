import Link from "next/link";
import { VISIBILITY_COPY } from "@codefox/shared/access";
import { SUITE_RECORD_TYPES } from "@codefox/shared/contracts/suite-graph.ts";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import type { Viewer } from "@/lib/spaces/access";
import { fennecPeer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { TRASH_DAYS } from "@/lib/pages/queries";
import { roomsEnabled } from "@/lib/rooms/enabled";
import { listRooms } from "@/lib/rooms/rooms";
import { COLLECTION_ACCESS, COLLECTION_SORTS, roomCounts, typeCollection, type CollectionRow } from "@/lib/spaces/collection";
import { archivedSpaces, closedCounts, deletedSpaces } from "@/lib/spaces/lifecycle";
import { markOf } from "@/lib/spaces/look";
import type { CollectionColumn, SpaceType } from "@/lib/spaces/types";
import { DayMonth } from "@/components/LocalTime";
import { LinkIcon, NewTabIcon, PinIcon } from "@/components/icons";
import { NewSpaceDialog } from "@/components/shell/NewSpaceDialog";
import { UrlSearch } from "@/components/shell/UrlSearch";
import { PageBand } from "@/components/shell/PageBand";
import { Crumbs } from "@/components/shell/Crumbs";
import { RestoreSpaceButton } from "@/components/spaces/SpaceClosing";
import { SpaceRowMenu } from "@/components/spaces/SpaceRowMenu";
import { SpacesBulk } from "@/components/spaces/SpacesBulk";
import { BulkPick, BulkPickAll, BulkToolbar } from "@/components/bulk/Bulk";
import { SpaceMark } from "@/components/spaces/SpaceMark";
import { linkedWords, linkWords, shellTypeOf } from "@/components/spaces/type-words";
import { inSentence } from "@/components/shell/rail-sections";
import { Chip } from "@/packages/brand/react/controls";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Count, ToolbarBand } from "@/packages/brand/react/ToolbarBand";

const n = (x: number, one: string, many: string) => `${x.toLocaleString("en-GB")} ${x === 1 ? one : many}`;

/** A column's heading. `kind` is All spaces' own: which type each row is. */
type Column = CollectionColumn | "kind";
const HEADINGS: Record<Column, string> = { kind: "Kind", record: "Linked to", pages: "Pages", members: "Members", rooms: "Rooms", updated: "Last changed", visibility: "Who can open it", created: "Made" };
/** On a phone a row is one line with the rest under its name (stack="line"): a day says which day it is. */
const PHONE_LABEL: Partial<Record<Column, string>> = { updated: "Changed", created: "Made" };
/** What All spaces shows of each, whatever its type. */
const ALL_COLUMNS: Column[] = ["kind", "pages", "members", "updated"];

const VIEWS = ["archived", "deleted"] as const;
/** A list's orders, as its Filter names them; the first is how it reads with none chosen. */
const SORT_LABELS = { recent: "Last changed first", name: "By name", new: "Newest first" } as const;

/** Where a linked record opens in its own product, when that product is paired here. */
function recordHref(type: SpaceType, id: string): string | null {
  const peer = type.link?.app === "fennec" ? fennecPeer() : null;
  if (!peer || !type.link) return null;
  const spec = (SUITE_RECORD_TYPES.fennec as Record<string, { path: ((id: string) => string) | null }>)[type.link.recordType];
  return spec?.path ? `${peer.origin}${spec.path(id)}` : null;
}

/**
 * A list of spaces (0043; den canon v9, 7.5, a group's page): one type's (`/spaces/<key>`, the page its rail section's
 * All row opens) or every type's (`/spaces`, All spaces). A Collection (4.1): its head with what it holds in figures,
 * then one card, the toolbar band (search, Filter by what you may do there, by your pins and by order, how many) and
 * the table, one row a space, its mark and name first and its columns after, a page at a time by keyset. For someone
 * with sixty spaces: the last changed lead unless another order is chosen, the search narrows by name, and each row's
 * end holds its actions (pin, people and settings, and for its managers archive and delete).
 *
 * Two more views share the head (0094), each drawn only once it holds something: Archived (every archived space the
 * person can read, restored by its managers) and Deleted (the ones they may restore, with the day each is removed for
 * good).
 */
export async function SpacesCollection({ viewer, admin, type, types, query }: { viewer: Viewer; admin: boolean; /** One type's list, or null for every type's. */ type: SpaceType | null; types: SpaceType[]; query: Record<string, string | string[] | undefined> }) {
  const base = type ? `/spaces/${type.key}` : "/spaces";
  const view = enumParam(query.view, VIEWS) ?? "open";
  const q = textParam(query.q) ?? "";
  const access = enumParam(query.access, COLLECTION_ACCESS) ?? null;
  const pinned = query.pinned === "yes";
  const sort = enumParam(query.sort, COLLECTION_SORTS) ?? null;
  const cursor = textParam(query.cursor) ?? null;
  const filtered = !!(q || access || pinned);
  const typeId = type?.id ?? null;
  const [page, all, closed, archived, deleted] = await Promise.all([
    typeCollection(getDb(), viewer, typeId, { q, access, pinned, sort, cursor }),
    filtered ? typeCollection(getDb(), viewer, typeId, {}) : null,
    closedCounts(getDb(), viewer),
    view === "archived" ? archivedSpaces(getDb(), viewer) : null,
    view === "deleted" ? deletedSpaces(getDb(), viewer) : null,
  ]);
  // "Linked to" only where a link can be made: a type that links no record, or links Fennec while Fennec is not
  // connected, would read "Not linked" on every row.
  const linkable = !!type?.link && (type.link.app !== "fennec" || fennecPeer() !== null);
  const columns: Column[] = type ? type.columns.filter((c) => (c !== "rooms" || roomsEnabled()) && (c !== "record" || linkable)) : ALL_COLUMNS;
  const rooms = columns.includes("rooms") ? await listRooms(getDb(), viewer) : [];
  const total = all?.total ?? page.total;
  const pinnedCount = (await typeCollection(getDb(), viewer, typeId, { pinned: true })).total;
  const roomsBy = roomCounts(rooms, page.rows.map((r) => r.space.id));
  const one = type ? inSentence(type.singular) : "space";
  const words = type ? inSentence(type.plural) : "spaces";
  const link = type ? linkWords(type.link) : null;
  // What the "Linked to" column shows, said once in the scope line: true with Fennec connected or not.
  const linked = type ? linkedWords(type.link, { total, linked: (all ?? page).linked }, type.link?.app === "fennec" && fennecPeer() !== null) : null;
  const facets: FilterFacet[] = [
    { name: "access", label: "What you can do", anyLabel: "Anything", options: [{ value: "edit", label: "Can edit" }, { value: "read", label: "Read only" }] },
    { name: "pinned", label: "Pinned", anyLabel: "Pinned or not", options: [{ value: "yes", label: "Pinned to your sidebar" }] },
    { name: "sort", label: "Order", anyLabel: SORT_LABELS.recent, options: [{ value: "name", label: SORT_LABELS.name }, { value: "new", label: SORT_LABELS.new }] },
  ];
  const kept = { q, access, pinned: pinned ? "yes" : null, sort: sort === "recent" ? null : sort };
  const shownArchived = archived ? archived.filter((a) => !type || a.space.type?.id === type.id) : [];
  const shownDeleted = deleted ? deleted.filter((d) => !type || d.typeId === type.id) : [];
  // The other views are offered once any space is in them (counted across types: a type's own count is on its tab once opened).
  const tabs = [
    { value: "open" as const, label: type ? type.plural : "Spaces" },
    ...(closed.archived || view === "archived" ? [{ value: "archived" as const, label: archived ? `Archived · ${shownArchived.length}` : "Archived" }] : []),
    ...(closed.deleted || view === "deleted" ? [{ value: "deleted" as const, label: deleted ? `Deleted · ${shownDeleted.length}` : "Deleted" }] : []),
  ];
  const newSpace = (primary = false) => <NewSpaceDialog types={types.map(shellTypeOf)} defaultType={type?.key} mayMirror={admin} primary={primary} />;
  const cell = (c: Column, row: CollectionRow) => {
    switch (c) {
      case "kind":
        return row.space.type ? <Link className="fx-link" href={`/spaces/${row.space.type.key}`}>{row.space.type.singular}</Link> : "Your agent's own";
      case "record": {
        if (!row.space.linkedRecordId) return <span className="fx-hint">Not linked</span>;
        const href = type ? recordHref(type, row.space.linkedRecordId) : null;
        return href ? (
          <a href={href} className="fx-link lib-record-link" target="_blank" rel="noreferrer">
            {link ? `Open in ${link.split(" ")[0]}` : "Open its record"}
            <NewTabIcon size={14} />
          </a>
        ) : (
          <Chip tone="quiet">{link ?? "Linked"}</Chip>
        );
      }
      case "pages":
        return n(row.pages, "page", "pages");
      case "members":
        // Everyone in the organisation opens a space on that rung, whoever its own members are ("1 member").
        return row.space.visibility === "org" && row.space.kind !== "personal" ? VISIBILITY_COPY.org.chip : n(row.members, "member", "members");
      case "rooms": {
        const r = roomsBy.get(row.space.id) ?? 0;
        return r ? <Link className="fx-link" href={hrefWith("/rooms", { space: row.space.slug })}>{n(r, "room", "rooms")}</Link> : <span className="fx-hint">No rooms</span>;
      }
      case "updated":
        // One date format in every list (den-library H2): "3 Nov", as Changed and Created read, never "8 minutes ago".
        return row.changedAt ? <DayMonth at={row.changedAt} /> : <span className="fx-hint">No pages yet</span>;
      case "visibility":
        return VISIBILITY_COPY[row.space.visibility].chip;
      case "created":
        return <DayMonth at={row.createdAt} />;
    }
  };
  const numeric = (c: Column) => c === "pages" || c === "members" || c === "rooms";
  return (
    <div className="lib-page lib-wide">
      {type && <Crumbs items={[{ label: "All spaces", href: "/spaces" }, { label: type.plural }]} />}
      <PageBand>
        <PageHeader
          title={type ? type.plural : "All spaces"}
          description={
            view === "archived"
              ? "Archived spaces are read only and out of the sidebar, search and Ask. Nothing in them was deleted, and the people managing one can restore it."
              : view === "deleted"
                ? `Deleted spaces you can restore. Each comes back exactly as it was for ${TRASH_DAYS} days, then its pages and files are removed for good.`
                : total
                  ? `${n(total, `${one} you can open`, `${words} you can open`)}${pinnedCount ? ` · ${pinnedCount} pinned to your sidebar` : ""}`
                  : `No ${words} you can open yet.`
          }
          actions={view === "open" ? <NewSpaceDialog types={types.map(shellTypeOf)} defaultType={type?.key} mayMirror={admin} defaultOpen={query.new === "1"} /> : undefined}
        />
        {/* The scope line says only what the head does not: what each of these is linked to, where the type links at all. */}
        {linked && view === "open" && (
          <p className="lib-scope">
            <LinkIcon size={14} />
            <span className="lib-part">{linked.charAt(0).toUpperCase() + linked.slice(1)}</span>
          </p>
        )}
        {tabs.length > 1 && <SegmentedLinks label={`${type ? type.plural : "Spaces"}: open, archived and deleted`} variant="underline" current="page" value={view} options={tabs} href={(v) => (v === "open" ? base : `${base}?view=${v}`)} />}
      </PageBand>
      {/* The table is the page's one region, named by its caption: a second landmark of the same name would be noise. */}
      <div className="lib-section">
        {view === "archived" ? (
          shownArchived.length ? (
            <Table caption={`Archived ${words}`} stack="line">
              <THead>
                <Tr>
                  <Th>{type ? type.singular : "Space"}</Th>
                  {!type && <Th>Kind</Th>}
                  <Th numeric>Pages</Th>
                  <Th>Archived</Th>
                  <Th><span className="fx-sr-only">Restore</span></Th>
                </Tr>
              </THead>
              <TBody>
                {shownArchived.map((a) => (
                  <Tr key={a.space.id}>
                    <Td>
                      <IdentCell lead={<SpaceMark mark={markOf(a.space)} name={a.space.name} slug={a.space.slug} />} title={<Link href={`/s/${a.space.slug}`}>{a.space.name}</Link>} titleText={a.space.name} />
                    </Td>
                    {!type && <Td>{a.space.type?.singular ?? "Your agent's own"}</Td>}
                    <Td numeric>{n(a.pages, "page", "pages")}</Td>
                    <Td label="Archived">
                      <DayMonth at={a.archivedAt} />
                      {a.archivedBy && <span className="fx-hint"> by {a.archivedBy}</span>}
                    </Td>
                    <Td align="end">{a.canRestore ? <RestoreSpaceButton spaceId={a.space.id} name={a.space.name} small /> : <span className="fx-hint">Its managers restore it</span>}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          ) : (
            <EmptyState bare title={`No archived ${words}`} hint="A space its managers archive waits here, read only, until they restore it." action={<Link className="fx-btn" href={base}>Back to {type ? type.plural : "all spaces"}</Link>} />
          )
        ) : view === "deleted" ? (
          shownDeleted.length ? (
            <Table caption={`Deleted ${words}`} stack="line">
              <THead>
                <Tr>
                  <Th>{type ? type.singular : "Space"}</Th>
                  <Th>It held</Th>
                  <Th>Deleted</Th>
                  <Th>Removed for good</Th>
                  <Th><span className="fx-sr-only">Restore</span></Th>
                </Tr>
              </THead>
              <TBody>
                {shownDeleted.map((d) => (
                  <Tr key={d.id}>
                    <Td>
                      <IdentCell title={d.name} titleText={d.name} sub={type ? undefined : (d.typePlural ?? undefined)} />
                    </Td>
                    <Td>
                      {n(d.pages, "page", "pages")}
                      {d.rooms ? `, ${n(d.rooms, "room", "rooms")}` : ""}
                    </Td>
                    <Td label="Deleted">
                      <DayMonth at={d.deletedAt} />
                      {d.deletedBy && <span className="fx-hint"> by {d.deletedBy}</span>}
                    </Td>
                    <Td label="Removed for good">
                      <DayMonth at={d.removedOn} />
                    </Td>
                    <Td align="end"><RestoreSpaceButton spaceId={d.id} name={d.name} deleted small /></Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          ) : (
            <EmptyState bare title={`No deleted ${words} to restore`} hint={`A space you manage that is deleted waits here for ${TRASH_DAYS} days.`} action={<Link className="fx-btn" href={base}>Back to {type ? type.plural : "all spaces"}</Link>} />
          )
        ) : total ? (
          <SpacesBulk spaces={page.rows.map((r) => ({ id: r.space.id, name: r.space.name, pinned: r.pinned }))} words={{ one, many: words }}>
          <Table
            caption={`All ${words}`}
            stack="line"
            toolbar={
              <BulkToolbar>
              <form action={base} role="search" aria-label={`Search ${words}`}>
                <ToolbarBand label={type ? type.plural : "All spaces"}>
                  <UrlSearch placeholder={`Search ${words}`} aria-label={`Search ${words} by name`} autoComplete="off" className="fx-toolbar-grow" data-fx-search />
                  <FilterMenu submitOnChange facets={facets} defaultValue={{ access: access ?? "", pinned: pinned ? "yes" : "", sort: sort && sort !== "recent" ? sort : "" }} />
                  <span className="fx-toolbar-note">
                    {filtered ? (
                      <>
                        <Count>{page.total}</Count> of {n(total, one, words)}
                      </>
                    ) : (
                      <>
                        <Count>{total}</Count> {total === 1 ? one : words}
                      </>
                    )}
                  </span>
                </ToolbarBand>
              </form>
              </BulkToolbar>
            }
            footer={
              cursor || page.next ? (
                <nav className="lib-pager" aria-label={`More ${words}`}>
                  {cursor && <Link className="fx-link" href={hrefWith(base, kept)}>Back to the first</Link>}
                  {page.next && <Link className="fx-link" href={hrefWith(base, { ...kept, cursor: page.next })}>More {words}</Link>}
                </nav>
              ) : undefined
            }
          >
            <THead>
              <Tr>
                <Th>
                  <BulkPickAll label={`Select every one of these ${words}`} />
                  {type ? type.singular : "Space"}
                </Th>
                {columns.map((c) => (
                  <Th key={c} numeric={numeric(c)}>
                    {HEADINGS[c]}
                  </Th>
                ))}
                <Th>
                  <span className="fx-sr-only">Actions</span>
                </Th>
              </Tr>
            </THead>
            <TBody>
              {page.rows.length === 0 && (
                <TableEmpty columns={columns.length + 2} filtered title={`No ${words} match`} hint="Try other words, or clear the search and the filter.">
                  <Link className="fx-btn" href={base}>Show all {words}</Link>
                </TableEmpty>
              )}
              {page.rows.map((row) => (
                <Tr key={row.space.id}>
                  <Td>
                    <IdentCell
                      lead={<SpaceMark mark={markOf(row.space)} name={row.space.name} slug={row.space.slug} />}
                      pick={<BulkPick id={row.space.id} name={row.space.name} />}
                      title={<Link href={`/s/${row.space.slug}`}>{row.space.name}</Link>}
                      titleText={row.space.name}
                      flags={
                        row.pinned || !row.canEdit ? (
                          <>
                            {row.pinned && (
                              <span className="lib-pinned">
                                <PinIcon size={12} filled /> Pinned
                              </span>
                            )}
                            {/* Said only where it is less than editing, as a space's own head says it. */}
                            {!row.canEdit && <Chip tone="quiet">Read only</Chip>}
                          </>
                        ) : undefined
                      }
                    />
                  </Td>
                  {columns.map((c) => (
                    <Td key={c} numeric={numeric(c)} label={c === "updated" && !row.changedAt ? undefined : PHONE_LABEL[c]}>
                      {cell(c, row)}
                    </Td>
                  ))}
                  <Td align="end">
                    <SpaceRowMenu
                      key={String(row.pinned)}
                      space={{ id: row.space.id, slug: row.space.slug, name: row.space.name, typePlural: row.space.type?.plural ?? null }}
                      pinned={row.pinned}
                      manages={row.space.kind !== "personal" && row.space.heldRight === "manage"}
                      trashDays={TRASH_DAYS}
                    />
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
          </SpacesBulk>
        ) : (
          <EmptyState bare title={`No ${words} yet`} hint={type ? `Make the first one: it shows here and under ${type.plural} in the sidebar.` : "Make the first one: it shows here and in the sidebar."} action={newSpace(true)} />
        )}
      </div>
    </div>
  );
}
