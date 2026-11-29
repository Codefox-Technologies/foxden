import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { pageFacts } from "@/lib/pages/overview";
import { TRASH_DAYS, trashedPages } from "@/lib/pages/queries";
import { canEditPages, getSpace } from "@/lib/spaces/access";
import { pageGlyph, type PageGlyph } from "@/components/kinds";
import { PageGlyphIcon } from "@/components/spaces/PageGlyph";
import { DayMonth } from "@/components/LocalTime";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { Chip, Input } from "@/packages/brand/react/controls";
import { FilterMenu } from "@/packages/brand/react/Filter";
import { LogoTile } from "@/packages/brand/react/Marks";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Count, ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { enumParam, textParam } from "@codefox/shared/list/params.ts";
import { RestoreButton } from "@/components/pages/PageControls";
import { PageBand } from "@/components/shell/PageBand";
import { Crumbs } from "@/components/shell/Crumbs";
import { BulkPick, BulkPickAll, BulkToolbar } from "@/components/bulk/Bulk";
import { TrashBulk } from "@/components/spaces/TrashBulk";

export const metadata: Metadata = { title: "Trash" };

const KINDS = { folder: "Folders", doc: "Docs", file: "Files", artifact: "Interactive pages" } as const;
type Kind = keyof typeof KINDS;
const kindOf = (glyph: PageGlyph): Kind => (glyph === "folder" || glyph === "doc" || glyph === "artifact" ? glyph : "file");

/** Days until a page trashed then goes for good, counted by the calendar so one day says one number; never less than one while it is still listed. */
const day = (ms: number) => Math.floor(ms / 86_400_000);
const left = (trashedAt: Date) => Math.max(1, day(trashedAt.getTime()) + TRASH_DAYS - day(Date.now()));
const daysLeft = (n: number) => (n === 1 ? "1 day left" : `${n} days left`);

/**
 * A space's trash: what was trashed, restorable for 30 days (§7.1), as every list in Library is drawn (ruling C):
 * one card, its toolbar band (a search for the trash, Filter by kind, how many), the header (Page, Trashed, Goes for
 * good), and Restore, the row's one action, named at its end (§7.5). A GET form, so a narrowed trash is a link.
 */
export default async function TrashPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const space = await getSpace(getDb(), viewer, { slug: (await params).slug });
  if (!space) notFound();
  const all = (await trashedPages(getDb(), viewer, space.id)) ?? [];
  const canEdit = canEditPages(space);
  const facts = await pageFacts(getDb(), viewer, all.map((p) => p.id));
  const glyph = (id: string) => pageGlyph(facts.get(id) ?? { kind: "doc" });
  const sp = await searchParams;
  const q = textParam(sp.q) ?? "";
  const kind = enumParam(sp.kind, Object.keys(KINDS) as Kind[]);
  const words = q.toLocaleLowerCase("en-GB");
  const trashed = all.filter((p) => (!words || p.title.toLocaleLowerCase("en-GB").includes(words)) && (!kind || kindOf(glyph(p.id)) === kind));
  const kinds = (Object.keys(KINDS) as Kind[]).filter((k) => all.some((p) => kindOf(glyph(p.id)) === k));
  const noun = all.length === 1 ? "trashed page" : "trashed pages";
  return (
    <div className="lib-page">
      <Crumbs items={[{ label: space.name, href: `/s/${space.slug}` }, { label: "Trash" }]} />
      <PageBand>
        <PageHeader
          title="Trash"
          description={
            all.length
              ? `Pages trashed in ${space.name} wait here for ${TRASH_DAYS} days, then go for good. ${canEdit ? "Restoring one brings back everything inside it." : space.archivedAt ? "The space is archived: once it is restored, so can they be." : "Someone who can edit this space can restore them."}`
              : `Pages trashed in ${space.name} wait here for ${TRASH_DAYS} days.`
          }
        />
      </PageBand>
      {/* The table is the screen's one region, named by its caption. */}
      <TrashBulk on={canEdit} pages={trashed.map((p) => ({ id: p.id, title: p.title }))} className="lib-collection">
        {all.length ? (
          <Table
            caption="Trashed pages"
            layout="fixed"
            density="compact"
            stack="line"
            toolbar={
              <BulkToolbar>
              <form action={`/s/${space.slug}/trash`} role="search" aria-label="Search the trash">
                <ToolbarBand label="Trashed pages">
                  <Input type="search" name="q" defaultValue={q} placeholder="Search the trash" aria-label="Search the trashed pages" autoComplete="off" className="fx-toolbar-grow" data-fx-search />
                  <FilterMenu submitOnChange facets={[{ name: "kind", label: "Kind", anyLabel: "Any kind", options: kinds.map((k) => ({ value: k, label: KINDS[k], hint: String(all.filter((p) => kindOf(glyph(p.id)) === k).length) })) }]} defaultValue={{ kind: kind ?? "" }} />
                  <span className="fx-toolbar-note">
                    {trashed.length < all.length ? (
                      <>
                        <Count>{trashed.length}</Count> of {all.length} {noun}
                      </>
                    ) : (
                      <>
                        <Count>{all.length}</Count> {noun}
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
                <Th>
                  <BulkPickAll label="Select every trashed page" />
                  Page
                </Th>
                <Th width={130}>Trashed</Th>
                <Th width={190}>Goes for good</Th>
                {canEdit && (
                  <Th width={112}>
                    <span className="fx-sr-only">Actions</span>
                  </Th>
                )}
              </Tr>
            </THead>
            <TBody>
              {!trashed.length && (
                <TableEmpty columns={canEdit ? 4 : 3} filtered headingLevel={3} title="Nothing in the trash matches" hint="Try other words, or clear the search and the filter.">
                  <Link className="fx-btn" href={`/s/${space.slug}/trash`}>Show the whole trash</Link>
                </TableEmpty>
              )}
              {trashed.map((p) => (
                <Tr key={p.id}>
                  <Td>
                    <IdentCell lead={<LogoTile kind="form" hue="grey" name={p.title} icon={<PageGlyphIcon glyph={glyph(p.id)} />} />} pick={<BulkPick id={p.id} name={p.title} />} title={p.title} />
                  </Td>
                  <Td label="Trashed" className="lib-trash-when">
                    <DayMonth at={p.trashedAt} />
                  </Td>
                  <Td label="Goes for good">
                    <DayMonth at={new Date(p.trashedAt.getTime() + TRASH_DAYS * 86_400_000)} />
                    {/* How long is left, in days: the number a person acts on. Marked once a week or less remains. */}
                    {left(p.trashedAt) <= 7 ? <Chip tone="warning" size="sm" className="lib-trash-left">{daysLeft(left(p.trashedAt))}</Chip> : <span className="fx-hint lib-trash-left">{daysLeft(left(p.trashedAt))}</span>}
                  </Td>
                  {canEdit && (
                    <Td align="end">
                      <RestoreButton pageId={p.id} title={p.title} />
                    </Td>
                  )}
                </Tr>
              ))}
            </TBody>
          </Table>
        ) : (
          <EmptyState
            title="Nothing in the trash"
            hint={`A page moved to the trash in ${space.name} can be restored from here.`}
            action={<Link className="fx-btn" href={`/s/${space.slug}`}>Back to {space.name}</Link>}
          />
        )}
      </TrashBulk>
    </div>
  );
}
