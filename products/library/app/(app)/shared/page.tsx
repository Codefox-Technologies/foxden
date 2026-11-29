import type { Metadata } from "next";
import Link from "next/link";
import { textParam } from "@codefox/shared/list/params.ts";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { sharedWithMe } from "@/lib/shares/read";
import { DayMonth, ExactTitle } from "@/components/LocalTime";
import { PageGlyphIcon } from "@/components/spaces/PageGlyph";
import { Person } from "@/packages/brand/react/Avatar";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { LogoTile } from "@/packages/brand/react/Marks";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Count, ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { personHueMap } from "@/packages/brand/react/person-hues";
import { PageBand } from "@/components/shell/PageBand";
import { UrlSearch } from "@/components/shell/UrlSearch";

export const metadata: Metadata = { title: "Shared with me" };

const n = (x: number) => `${x} ${x === 1 ? "page" : "pages"}`;

/**
 * Shared with me (design §8.4): every page a colleague shared with this person, one version each, read
 * only. Sharing does not add them to the page's space, so this is the way to it. Drawn as every list in Library is
 * (ruling C): one card, its toolbar band (a search by title or by who shared it, how many), then the table: the page,
 * who shared it and when, newest first. A GET form, so a narrowed list is a link.
 */
export default async function SharedWithMePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const all = await sharedWithMe(getDb(), viewerOf(user));
  const q = textParam((await searchParams).q) ?? "";
  const words = q.toLocaleLowerCase("en-GB");
  const items = words ? all.filter((s) => s.title.toLocaleLowerCase("en-GB").includes(words) || s.by.toLocaleLowerCase("en-GB").includes(words)) : all;
  const hueOf = personHueMap(all.map((s) => ({ id: s.byEmail })));
  return (
    <div className="lib-page lib-wide">
      <PageBand>
        <PageHeader
          title="Shared with me"
          description={all.length ? "Pages colleagues sent you to read. Each stays as it was when they shared it, whatever is written after." : "Pages colleagues send you to read show up here."}
        />
      </PageBand>
      {all.length ? (
        <div className="lib-collection">
          <Table
            caption="Pages shared with you"
            layout="fixed"
            stack="line"
            toolbar={
              <form action="/shared" role="search" aria-label="Search what is shared with you">
                <ToolbarBand label="Shared with you">
                  <UrlSearch placeholder="Search by title or person" aria-label="Search the pages shared with you, by title or by who shared them" autoComplete="off" className="fx-toolbar-grow" data-fx-search />
                  <span className="fx-toolbar-note">
                    {words ? (
                      <>
                        <Count>{items.length}</Count> of {n(all.length)}
                      </>
                    ) : (
                      <>
                        <Count>{all.length}</Count> {all.length === 1 ? "page" : "pages"}
                      </>
                    )}
                  </span>
                </ToolbarBand>
              </form>
            }
          >
            <THead>
              <Tr>
                <Th>Page</Th>
                <Th width={240}>Shared by</Th>
                <Th width={120}>Shared</Th>
              </Tr>
            </THead>
            <TBody>
              {!items.length && (
                <TableEmpty columns={3} filtered headingLevel={2} title={`Nothing shared with you matches “${q}”`} hint="Try a word from its title, or the name of the person who shared it.">
                  <Link className="fx-btn" href="/shared">Show everything shared with you</Link>
                </TableEmpty>
              )}
              {items.map((s) => {
                const glyph = s.pageKind === "artifact" ? "artifact" : s.pageKind === "file" ? "file" : "doc";
                return (
                  <Tr key={s.id} href={`/shared/${s.id}`}>
                    <Td>
                      <IdentCell
                        lead={<LogoTile kind="form" hue="grey" name={s.title} icon={<PageGlyphIcon glyph={glyph} named={false} />} />}
                        title={<Link href={`/shared/${s.id}`}>{s.title}</Link>}
                        titleText={s.title}
                        sub={s.version ? `Version ${s.version}, read only` : "Read only"}
                      />
                    </Td>
                    <Td>
                      <span title={s.byEmail}>
                        <Person name={s.by} size="sm" hue={hueOf.get(s.byEmail)} />
                      </span>
                    </Td>
                    <Td label="Shared">
                      <ExactTitle at={s.sharedAt}>
                        <DayMonth at={s.sharedAt} />
                      </ExactTitle>
                    </Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        </div>
      ) : (
        <EmptyState
          title="Nothing shared with you yet"
          hint="When a colleague shares a page from a space you are not in, it shows up here and in your inbox."
          action={<Link className="fx-btn" href="/">Go home</Link>}
        />
      )}
    </div>
  );
}
