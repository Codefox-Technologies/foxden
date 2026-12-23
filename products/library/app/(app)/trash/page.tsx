import type { Metadata } from "next";
import Link from "next/link";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { pageFacts } from "@/lib/pages/overview";
import { TRASH_DAYS, trash } from "@/lib/pages/queries";
import { deletedSpaces } from "@/lib/spaces/lifecycle";
import { pageGlyph } from "@/components/kinds";
import { PageGlyphIcon } from "@/components/spaces/PageGlyph";
import { DayMonth } from "@/components/LocalTime";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { Chip, Input } from "@/packages/brand/react/controls";
import { FilterMenu } from "@/packages/brand/react/Filter";
import { LogoTile } from "@/packages/brand/react/Marks";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Count, ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { RestoreButton } from "@/components/pages/PageControls";
import { PageBand } from "@/components/shell/PageBand";
import { BulkPick, BulkPickAll, BulkToolbar } from "@/components/bulk/Bulk";
import { RestoreSpaceButton } from "@/components/spaces/SpaceClosing";
import { TrashBulk } from "@/components/spaces/TrashBulk";

export const metadata: Metadata = { title: "Trash" };

const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

/** Days until something deleted then goes for good, counted by the calendar so one day says one number; never less than one while it is still listed. */
const day = (ms: number) => Math.floor(ms / 86_400_000);
const goesOn = (deletedAt: Date) => new Date(deletedAt.getTime() + TRASH_DAYS * 86_400_000);

function GoesForGood({ on }: { on: Date }) {
  const left = Math.max(1, day(on.getTime()) - day(Date.now()));
  const words = `${count(left, "day", "days")} left`;
  return (
    <>
      <DayMonth at={on} />
      {left <= 7 ? <Chip tone="warning" size="sm" className="lib-trash-left">{words}</Chip> : <span className="fx-hint lib-trash-left">{words}</span>}
    </>
  );
}

/**
 * Pages from spaces the person can edit, and deleted spaces they may restore, for the 30 days before each
 * goes for good.
 */
export default async function TrashPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const viewer = viewerOf(await requirePageUser());
  const [all, deleted, sp] = await Promise.all([trash(getDb(), viewer), deletedSpaces(getDb(), viewer), searchParams]);
  const q = textParam(sp.q) ?? "";
  const words = q.toLocaleLowerCase("en-GB");
  const slug = textParam(sp.space) ?? "";
  const holds = (name: string) => !words || name.toLocaleLowerCase("en-GB").includes(words);
  const trashed = all.filter((p) => holds(p.title) && (!slug || p.space.slug === slug));
  const spaces = deleted.filter((d) => !slug && holds(d.name));
  const facts = await pageFacts(getDb(), viewer, trashed.map((p) => p.id));
  const from = [...new Map(all.map((p) => [p.space.slug, p.space.name])).entries()].sort((a, b) => a[1].localeCompare(b[1], "en-GB"));
  return (
    <div className="lib-page lib-wide">
      <PageBand>
        <PageHeader title="Trash" description={`Deleted pages and spaces wait here for ${TRASH_DAYS} days, then go for good. Restoring one brings back everything inside it.`} />
      </PageBand>
      {spaces.length > 0 && (
        <section className="lib-section" aria-labelledby="trash-spaces">
          <h2 id="trash-spaces">Spaces</h2>
          <Table caption="Deleted spaces" stack="line">
            <THead>
              <Tr>
                <Th>Space</Th>
                <Th>It held</Th>
                <Th>Deleted</Th>
                <Th>Goes for good</Th>
                <Th><span className="fx-sr-only">Restore</span></Th>
              </Tr>
            </THead>
            <TBody>
              {spaces.map((d) => (
                <Tr key={d.id}>
                  <Td><IdentCell title={d.name} titleText={d.name} sub={d.typePlural ?? undefined} /></Td>
                  <Td>
                    {count(d.pages, "page", "pages")}
                    {d.rooms ? `, ${count(d.rooms, "room", "rooms")}` : ""}
                  </Td>
                  <Td label="Deleted">
                    <DayMonth at={d.deletedAt} />
                    {d.deletedBy && <span className="fx-hint"> by {d.deletedBy}</span>}
                  </Td>
                  <Td label="Goes for good"><GoesForGood on={d.removedOn} /></Td>
                  <Td align="end"><RestoreSpaceButton spaceId={d.id} name={d.name} deleted small /></Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </section>
      )}
      {all.length > 0 ? (
        <section className="lib-section" aria-labelledby="trash-pages">
          {spaces.length > 0 && <h2 id="trash-pages">Pages</h2>}
          <TrashBulk pages={trashed.map((p) => ({ id: p.id, title: p.title }))}>
            <Table
              caption="Trashed pages"
              layout="fixed"
              density="compact"
              stack="line"
              toolbar={
                <BulkToolbar>
                  <form action="/trash" role="search" aria-label="Search the trash">
                    <ToolbarBand label="Trashed pages">
                      <Input type="search" name="q" defaultValue={q} placeholder="Search the trash" aria-label="Search the trash" autoComplete="off" className="fx-toolbar-grow" data-fx-search />
                      <FilterMenu submitOnChange facets={[{ name: "space", label: "Space", anyLabel: "Every space", options: from.map(([value, label]) => ({ value, label })) }]} defaultValue={{ space: slug }} />
                      <span className="fx-toolbar-note">
                        <Count>{trashed.length}</Count>
                        {trashed.length < all.length ? ` of ${count(all.length, "page", "pages")}` : ` ${all.length === 1 ? "page" : "pages"}`}
                      </span>
                    </ToolbarBand>
                  </form>
                </BulkToolbar>
              }
            >
              <THead>
                <Tr>
                  <Th>
                    <BulkPickAll label="Select every trashed page" />
                    Page
                  </Th>
                  <Th width={180}>Space</Th>
                  <Th width={110}>Trashed</Th>
                  <Th width={190}>Goes for good</Th>
                  <Th width={112}><span className="fx-sr-only">Actions</span></Th>
                </Tr>
              </THead>
              <TBody>
                {!trashed.length && (
                  <TableEmpty columns={5} filtered headingLevel={3} title="Nothing in the trash matches" hint="Try other words, or clear the search and the filter.">
                    <Link className="fx-btn" href="/trash">Show the whole trash</Link>
                  </TableEmpty>
                )}
                {trashed.map((p) => (
                  <Tr key={p.id}>
                    <Td>
                      <IdentCell lead={<LogoTile kind="form" hue="grey" name={p.title} icon={<PageGlyphIcon glyph={pageGlyph(facts.get(p.id) ?? { kind: "doc" })} />} />} pick={<BulkPick id={p.id} name={p.title} />} title={p.title} />
                    </Td>
                    <Td><Link className="fx-link" href={hrefWith("/trash", { space: p.space.slug })}>{p.space.name}</Link></Td>
                    <Td label="Trashed" className="lib-trash-when"><DayMonth at={p.trashedAt} /></Td>
                    <Td label="Goes for good"><GoesForGood on={goesOn(p.trashedAt)} /></Td>
                    <Td align="end"><RestoreButton pageId={p.id} title={p.title} /></Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </TrashBulk>
        </section>
      ) : (
        !spaces.length && <EmptyState title="Nothing in the trash" hint="A page or a space you delete can be restored from here." action={<Link className="fx-btn" href="/spaces">Back to all spaces</Link>} />
      )}
    </div>
  );
}
