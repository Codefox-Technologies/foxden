import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EmptyState } from "@/packages/brand/react/feedback";
import { shownValue, type PortalFieldMeta } from "@/lib/portal/format";
import { countOf, headingOf, resolveLayout, type ResolvedLayout } from "@/lib/portal/layout";
import { kanbanColumns, portalBoardPage, type BoardMeta, type RowItem } from "@/lib/portal/views";
import { portalContext } from "../../../_ui/context";
import { IconColumns, IconList, IconPlus, IconSearch } from "../../../_ui/icons";
import { tone, Value } from "../../../_ui/values";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ board: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { shell } = await portalContext();
  const id = (await params).board;
  const b = shell.boards.find((x) => x.id === id);
  return { title: b?.name ?? "Board" };
}

/** Everything here is the account's own copy. */
export default async function BoardPage({ params, searchParams }: Props) {
  const { board: boardId } = await params;
  const sp = await searchParams;
  const { actor, shell } = await portalContext();
  const q = (one(sp.q) ?? "").slice(0, 100);
  const stage = one(sp.stage);
  const view = one(sp.view) === "board" ? "board" : "list";
  const page = await portalBoardPage(actor, boardId, { q, stage });
  if (!page) notFound();
  const { board, rows, total: matched } = page;
  const summary = shell.boards.find((b) => b.id === board.id);
  const layout = resolveLayout(board.fields, board.layout);
  const { status, kanban, words } = layout;
  // A board without a board view shows its list, whatever the link asked for.
  const shown = view === "board" && kanban ? "board" : "list";
  const href = (p: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    const next = { view: shown === "board" ? "board" : undefined, q: q || undefined, stage, ...p };
    for (const [k, v] of Object.entries(next)) if (v) u.set(k, v);
    const s = u.toString();
    return `/portal/b/${board.id}${s ? `?${s}` : ""}`;
  };
  const filtered = !!q || !!stage;
  const total = summary?.records ?? rows.length;
  return (
    <>
      <header className="px-pagehead">
        <div>
          <h1 className="px-title">{board.name}</h1>
          <p className="px-lede">{countOf(total, words)} shared with you{summary?.awaiting ? `, ${summary.awaiting} waiting on you` : ""}.{filtered && rows.length > 0 ? ` ${matched.toLocaleString("en-GB")} ${matched === 1 ? "match" : "matches"}.` : ""}</p>
        </div>
        <div className="px-pagehead-actions">
          {board.requestForm && <Link className="fx-btn fx-btn-primary" href={`/portal/b/${board.id}/new`}><IconPlus />{board.requestForm.heading || "Raise a request"}</Link>}
        </div>
      </header>

      {board.updating ? (
        <div className="px-card px-card-pad"><EmptyState moment="waiting" title="This board is being updated" hint="It'll be back in a moment. Refresh the page shortly." /></div>
      ) : (
        <>
          <div className="px-toolbar">
            {kanban && (
              <nav className="px-views" aria-label="View">
                <Link href={href({ view: undefined })} aria-current={shown === "list" ? "page" : undefined}><IconList />List</Link>
                <Link href={href({ view: "board" })} aria-current={shown === "board" ? "page" : undefined}><IconColumns />Board</Link>
              </nav>
            )}
            <form className="px-search" role="search" action={`/portal/b/${board.id}`}>
              {shown === "board" && <input type="hidden" name="view" value="board" />}
              {stage && <input type="hidden" name="stage" value={stage} />}
              <IconSearch />
              <label className="px-sr" htmlFor="q">Search {board.name}</label>
              <input id="q" className="fx-input" type="search" name="q" defaultValue={q} placeholder={`Search ${board.name}`} />
            </form>
            {status && summary && summary.mix.length > 0 && (
              <nav className="px-filters" aria-label="Stage">
                <Link href={href({ stage: undefined })} aria-current={!stage ? "true" : undefined}>All <b>{summary.records}</b></Link>
                {summary.mix.map((s) => (
                  <Link key={s.id} className={tone(s.colour)} href={href({ stage: s.id })} aria-current={stage === s.id ? "true" : undefined}>{s.label} <b>{s.n}</b></Link>
                ))}
              </nav>
            )}
          </div>

          {rows.length === 0 ? (
            <div className="px-card px-card-pad">
              <EmptyState filtered={filtered} title={filtered ? "Nothing matches" : "Nothing here yet"}
                hint={filtered ? <Link href={href({ q: undefined, stage: undefined })}>Clear the search</Link> : "When the team shares something here, you'll see it."} />
            </div>
          ) : shown === "board" ? <Kanban board={board} rows={rows} layout={layout} /> : <List rows={rows} layout={layout} />}
          {rows.length > 0 && rows.length < matched && (
            <p className="px-lede">Showing the newest {rows.length.toLocaleString("en-GB")} of {matched.toLocaleString("en-GB")}. Search or pick a stage to find the others.</p>
          )}
        </>
      )}
    </>
  );
}

function List({ rows, layout }: { rows: RowItem[]; layout: ResolvedLayout }) {
  return (
    <>
      <div className="px-card px-list-desktop">
        <div className="px-listwrap">
          <table className="px-table">
            <thead><tr><th scope="col">{headingOf(layout.words.item)}</th>{layout.list.map((f) => <th key={f.id} scope="col">{f.name}</th>)}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><span className="px-cell-title"><Link className="px-rowlink" href={`/portal/r/${r.id}`}>{r.title}</Link><span className="px-id">{r.displayId}</span></span></td>
                  {layout.list.map((f) => <td key={f.id} data-type={f.type}><Value field={f} value={r.values[f.id]} compact /></td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="px-cards px-list-phone">
        {rows.map((r) => <ItemCard key={r.id} row={r} cols={layout.cards} className="px-card px-itemcard" />)}
      </div>
    </>
  );
}

function ItemCard({ row, cols, className }: { row: RowItem; cols: PortalFieldMeta[]; className: string }) {
  const shown = cols.filter((f) => shownValue(f, row.values[f.id]).kind !== "empty");
  return (
    <article className={className}>
      <div><Link className="px-rowlink" href={`/portal/r/${row.id}`}>{row.title}</Link><div className="px-id" style={{ marginTop: 3 }}>{row.displayId}</div></div>
      {shown.length > 0 && <div className="px-itemcard-meta">{shown.map((f) => <span key={f.id}><Value field={f} value={row.values[f.id]} compact /></span>)}</div>}
    </article>
  );
}

function Kanban({ board, rows, layout }: { board: BoardMeta; rows: RowItem[]; layout: ResolvedLayout }) {
  const columns = kanbanColumns(board, rows) ?? [];
  const cardCols = layout.kanbanCards;
  return (
    <div className="px-kanban" role="list" aria-label={`${board.name} by stage`}>
      {columns.map((c) => (
        <section key={c.stage.id} className={`px-col ${tone(c.stage.colour)}${c.rows.length ? "" : " px-col-none"}`} role="listitem" aria-label={`${c.stage.label}: ${c.rows.length}`}>
          <div className="px-col-head"><b>{c.stage.label}</b><span>{c.rows.length}</span></div>
          {c.rows.length === 0 ? <div className="px-col-empty">Nothing here</div>
            : c.rows.map((r) => <ItemCard key={r.id} row={r} cols={cardCols} className="px-card px-kcard" />)}
        </section>
      ))}
    </div>
  );
}
