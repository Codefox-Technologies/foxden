import type { Metadata } from "next";
import Link from "next/link";
import { VISIBILITY_COPY } from "@codefox/shared/access";
import { SUITE_RECORD_TYPES } from "@codefox/shared/contracts/suite-graph.ts";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { fennecPeer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { TRASH_DAYS } from "@/lib/pages/queries";
import { COLLECTION_ACCESS, COLLECTION_SORTS, typeCollection, type CollectionRow } from "@/lib/spaces/collection";
import { archivedSpaces, closedCounts } from "@/lib/spaces/lifecycle";
import { markOf } from "@/lib/spaces/look";
import { listSpaceTypes, type SpaceType } from "@/lib/spaces/types";
import { DayMonth } from "@/components/LocalTime";
import { LinkIcon, NewTabIcon, PinIcon } from "@/components/icons";
import { NewSpaceDialog } from "@/components/shell/NewSpaceDialog";
import { UrlSearch } from "@/components/shell/UrlSearch";
import { PageBand } from "@/components/shell/PageBand";
import { RestoreSpaceButton } from "@/components/spaces/SpaceClosing";
import { SpaceRowMenu } from "@/components/spaces/SpaceRowMenu";
import { SpacesBulk } from "@/components/spaces/SpacesBulk";
import { BulkPick, BulkPickAll, BulkToolbar } from "@/components/bulk/Bulk";
import { SpaceMark } from "@/components/spaces/SpaceMark";
import { linkedWords, placeOfLink, recordWords, shellTypeOf } from "@/components/spaces/type-words";
import { inSentence } from "@/components/shell/rail-sections";
import { Chip } from "@/packages/brand/react/controls";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Count, ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { FromApp } from "@/packages/brand/react/OtherApp";

const n = (x: number, one: string, many: string) => `${x.toLocaleString("en-GB")} ${x === 1 ? one : many}`;

type Column = "kind" | "record" | "pages" | "members" | "updated";
const HEADINGS: Record<Column, string> = { kind: "Kind", record: "Linked to", pages: "Pages", members: "Members", updated: "Last changed" };
const PHONE_LABEL: Partial<Record<Column, string>> = { updated: "Changed" };

const VIEWS = ["archived"] as const;
const SORT_LABELS = { recent: "Last changed first", name: "By name", new: "Newest first" } as const;

function recordHref(type: SpaceType, id: string): string | null {
  const peer = type.link?.app === "fennec" ? fennecPeer() : null;
  if (!peer || !type.link) return null;
  const spec = (SUITE_RECORD_TYPES.fennec as Record<string, { path: ((id: string) => string) | null }>)[type.link.recordType];
  return spec?.path ? `${peer.origin}${spec.path(id)}` : null;
}

/** The kind of space the list is narrowed to, by its key; null for every kind (and for a key no kind has). */
const typeOf = (types: SpaceType[], key: string | string[] | undefined) => types.find((t) => t.key === textParam(key)) ?? null;

type Params = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ searchParams }: Params): Promise<Metadata> {
  const user = await requirePageUser();
  const type = typeOf(await listSpaceTypes(getDb(), user.organisationId), (await searchParams).type);
  return { title: type?.plural ?? "All spaces" };
}

/** A person's own space is not in the list: it is the first row of their sidebar. */
export default async function AllSpacesPage({ searchParams }: Params) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const admin = user.role === "admin";
  const query = await searchParams;
  const types = await listSpaceTypes(getDb(), user.organisationId);
  const type = typeOf(types, query.type);
  const base = type ? hrefWith("/spaces", { type: type.key }) : "/spaces";
  const view = enumParam(query.view, VIEWS) ?? "open";
  const q = textParam(query.q) ?? "";
  const access = enumParam(query.access, COLLECTION_ACCESS) ?? null;
  const pinned = query.pinned === "yes";
  const sort = enumParam(query.sort, COLLECTION_SORTS) ?? null;
  const cursor = textParam(query.cursor) ?? null;
  const filtered = !!(q || access || pinned);
  const typeId = type?.id ?? null;
  const [page, all, closed, archived] = await Promise.all([
    typeCollection(getDb(), viewer, typeId, { q, access, pinned, sort, cursor }),
    filtered ? typeCollection(getDb(), viewer, typeId, {}) : null,
    closedCounts(getDb(), viewer),
    view === "archived" ? archivedSpaces(getDb(), viewer) : null,
  ]);
  // Only where a link can be made, else every row would read "Not linked".
  const linkable = !!type?.link && (type.link.app !== "fennec" || fennecPeer() !== null);
  const columns: Column[] = type ? [...(linkable ? (["record"] as const) : []), "pages", "members", "updated"] : ["kind", "pages", "members", "updated"];
  const total = all?.total ?? page.total;
  const pinnedCount = (await typeCollection(getDb(), viewer, typeId, { pinned: true })).total;
  const one = type ? inSentence(type.singular) : "space";
  const words = type ? inSentence(type.plural) : "spaces";
  const link = type ? recordWords(type.link) : null;
  const linked = type ? linkedWords(type.link, { total, linked: (all ?? page).linked }, type.link?.app === "fennec" && fennecPeer() !== null) : null;
  const facets: FilterFacet[] = [
    { name: "type", label: "Kind", anyLabel: "Every kind", options: types.map((t) => ({ value: t.key, label: t.plural })) },
    { name: "access", label: "What you can do", anyLabel: "Anything", options: [{ value: "edit", label: "Can edit" }, { value: "read", label: "Read only" }] },
    { name: "pinned", label: "Pinned", anyLabel: "Pinned or not", options: [{ value: "yes", label: "Pinned to your sidebar" }] },
    { name: "sort", label: "Order", anyLabel: SORT_LABELS.recent, options: [{ value: "name", label: SORT_LABELS.name }, { value: "new", label: SORT_LABELS.new }] },
  ];
  const kept = { type: type?.key, q, access, pinned: pinned ? "yes" : null, sort: sort === "recent" ? null : sort };
  const shownArchived = archived ? archived.filter((a) => !type || a.space.type?.id === type.id) : [];
  const tabs = [
    { value: "open" as const, label: type ? type.plural : "Spaces" },
    ...(closed.archived || view === "archived" ? [{ value: "archived" as const, label: archived ? `Archived · ${shownArchived.length}` : "Archived" }] : []),
  ];
  const newSpace = (primary = false) => <NewSpaceDialog types={types.map(shellTypeOf)} defaultType={type?.key} mayMirror={admin} primary={primary} />;
  const cell = (c: Column, row: CollectionRow) => {
    switch (c) {
      case "kind":
        return row.space.type ? <Link className="fx-link" href={hrefWith("/spaces", { type: row.space.type.key })}>{row.space.type.singular}</Link> : "Your agent's own";
      case "record": {
        if (!row.space.linkedRecordId) return <span className="fx-hint">Not linked</span>;
        const href = type ? recordHref(type, row.space.linkedRecordId) : null;
        if (href && type?.link) return <FromApp app={type.link.app} href={href}>{`Open in ${placeOfLink(type.link)}`}</FromApp>;
        return href ? (
          <a href={href} className="fx-link lib-record-link" target="_blank" rel="noreferrer">
            Open its record
            <NewTabIcon size={14} />
          </a>
        ) : (
          <Chip tone="quiet">{link ?? "Linked"}</Chip>
        );
      }
      case "pages":
        return n(row.pages, "page", "pages");
      case "members":
        // Everyone in the organisation opens a space on this rung, whoever its own members are.
        return row.space.visibility === "org" && row.space.kind !== "personal" ? VISIBILITY_COPY.org.chip : n(row.members, "member", "members");
      case "updated":
        return row.changedAt ? <DayMonth at={row.changedAt} /> : <span className="fx-hint">No pages yet</span>;
    }
  };
  const numeric = (c: Column) => c === "pages" || c === "members";
  return (
    <div className="lib-page lib-wide">
      <PageBand>
        <PageHeader
          title={type ? type.plural : "All spaces"}
          description={
            view === "archived"
              ? "Archived spaces are read only and out of the sidebar, search and Ask. Nothing in them was deleted, and the people managing one can restore it."
              : total
                ? `${n(total, `${one} you can open`, `${words} you can open`)}${pinnedCount ? ` · ${pinnedCount} pinned to your sidebar` : ""}`
                  : `No ${words} you can open yet.`
          }
          actions={view === "open" ? <NewSpaceDialog types={types.map(shellTypeOf)} defaultType={type?.key} mayMirror={admin} defaultOpen={query.new === "1"} /> : undefined}
        />
        {linked && view === "open" && (
          <p className="lib-scope">
            <LinkIcon size={14} />
            <span className="lib-part">{linked.charAt(0).toUpperCase() + linked.slice(1)}</span>
          </p>
        )}
        {tabs.length > 1 && <SegmentedLinks label={`${type ? type.plural : "Spaces"}: open and archived`} variant="underline" current="page" value={view} options={tabs} href={(v) => (v === "open" ? base : hrefWith("/spaces", { type: type?.key, view: v }))} />}
      </PageBand>
      {query.company === "none" && (
        <div className="lib-banner" role="note">
          <span>There is no space for that company that you can open. It may not have one yet, or its managers can add you.</span>
        </div>
      )}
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
        ) : total ? (
          <SpacesBulk spaces={page.rows.map((r) => ({ id: r.space.id, name: r.space.name, pinned: r.pinned }))} words={{ one, many: words }}>
          <Table
            caption={`All ${words}`}
            stack="line"
            toolbar={
              <BulkToolbar>
              <form action="/spaces" role="search" aria-label={`Search ${words}`}>
                <ToolbarBand label={type ? type.plural : "All spaces"}>
                  <UrlSearch placeholder={`Search ${words}`} aria-label={`Search ${words} by name`} autoComplete="off" className="fx-toolbar-grow" data-fx-search />
                  <FilterMenu submitOnChange facets={facets} defaultValue={{ type: type?.key ?? "", access: access ?? "", pinned: pinned ? "yes" : "", sort: sort && sort !== "recent" ? sort : "" }} />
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
                  {cursor && <Link className="fx-link" href={hrefWith("/spaces", kept)}>Back to the first</Link>}
                  {page.next && <Link className="fx-link" href={hrefWith("/spaces", { ...kept, cursor: page.next })}>More {words}</Link>}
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
