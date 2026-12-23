import { Alert } from "@/packages/brand/react/Notice";
import Link from "next/link";
import { requirePageActor } from "@/lib/auth/page";
import { typeLabels } from "@/lib/changesets/model";
import { loadAccessScope } from "@/lib/access/boards";
import { isDomainError } from "@/lib/core/errors";
import { searchRecords, MAX_SEARCH_OFFSET, type SearchResult } from "@/lib/core/search/search";
import { withReadSnapshot } from "@/lib/db/tx";
import { EmptyState } from "@/packages/brand/react/feedback";
import { PageHead } from "@/components/shell/PageHead";
import { Parts } from "@/components/search/Parts";
import { ScopeSelect } from "@/components/search/ScopeSelect";
import { ColourChip } from "@/components/fields/ColourDot";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Search } from "lucide-react";
import { ICON } from "@/components/ui/icons";
import { hitDetails, type HitDetail } from "@/lib/ui/search-view";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { BoardFace } from "@/components/shell/WorkspaceContext";

export const dynamic = "force-dynamic";

export async function generateMetadata({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = (textParam((await searchParams).q) ?? "").trim().slice(0, 60);
  return { title: q ? `${q} · Search` : "Search" };
}

const PAGE = 20;

/** Access is filtered in lib/core/search/search.ts; this page only renders what it returns. */
export default async function SearchPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePageActor("/search");
  const sp = await searchParams;
  const q = (textParam(sp.q) ?? "").slice(0, 200);
  const boardKey = textParam(sp.board) ?? "";
  const typeId = textParam(sp.type) ?? "";
  const offset = Math.min(Math.max(0, Math.trunc(Number(textParam(sp.offset)) || 0)), MAX_SEARCH_OFFSET);

  const { boards, result, error, details } = await withReadSnapshot(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    const boards = [...scope.boards.values()].filter((b) => scope.grants.has(b.id) && !b.archivedAt)
      .sort((a, b) => a.name.localeCompare(b.name, "en-GB"));
    // A key the person can't list resolves to an id search refuses exactly like an unknown one.
    const boardId = boardKey ? ([...scope.boards.values()].find((b) => b.key === boardKey)?.id ?? "unknown") : undefined;
    const none = new Map<string, HitDetail>();
    if (!q.trim()) return { boards, result: null as SearchResult | null, error: null as string | null, details: none };
    try {
      const result = await searchRecords(tx, actor, { q, boardId, typeId: typeId || undefined, limit: PAGE, offset });
      return { boards, result, error: null, details: await hitDetails(tx, actor, result.hits) };
    } catch (e) {
      if (isDomainError(e) && e.code === "not_found") return { boards, result: null, error: e.message, details: none };
      throw e;
    }
  });

  const href = (over: Record<string, string | number | undefined>) => {
    const all = { q, board: boardKey, type: typeId, offset: 0, ...over };
    return hrefWith("/search", { ...all, offset: all.offset || undefined });
  };
  const typeName = typeLabels({ types: (result?.byType ?? []).map((t) => ({ key: t.typeId, name: t.typeName, archived: false })), boards: boards.map((b) => ({ name: b.name, objectType: b.objectTypeId, archived: false })) });
  const selected = result?.byType.find((t) => t.typeId === typeId);
  const shownTotal = selected?.count ?? result?.total ?? 0;
  const emptyPage = result && result.total > 0 && result.hits.length === 0;
  const atLimit = offset + PAGE < shownTotal && offset + PAGE > MAX_SEARCH_OFFSET;

  return (
    <div className="wl-page wl-search-page">
      <PageHead title="Search" description="Titles and text fields of every record you can see." />
      <form className="sx-search-bar" action="/search" role="search">
        <label className="sx-search-field">
          <Search {...ICON} aria-hidden />
          <input type="search" name="q" defaultValue={q} placeholder="Search records" aria-label="Search records" data-fx-search="" autoFocus />
        </label>
        <div className="sx-search-scope"><ScopeSelect boards={boards.map((b) => ({ key: b.key, name: b.name }))} value={boardKey} /></div>
        <button className="fx-btn fx-btn-primary" type="submit">Search</button>
      </form>

      {error && <Alert tone="danger" live="assertive">{error}</Alert>}
      {result && result.total > 0 && (
        <nav className="sx-search-types" aria-label="Filter by type">
          <Link className="sx-search-type" href={href({ type: "" })} aria-current={!selected ? "page" : undefined}>All <span className="sx-search-count">{result.total}</span></Link>
          {result.byType.map((t) => (
            <Link key={t.typeId} className="sx-search-type" href={href({ type: t.typeId })} aria-current={typeId === t.typeId ? "page" : undefined}>
              {typeName(t.typeId)} <span className="sx-search-count">{t.count}</span>
            </Link>
          ))}
        </nav>
      )}
      {!result && !error && <EmptyState moment="waiting" title="Search every board you can read" hint="Titles and text fields, across boards. Ctrl K searches from anywhere." />}
      {result && result.total === 0 && <EmptyState filtered title="Nothing matches" hint={boardKey ? `No record on this board matches “${q}”.` : `No record you can see matches “${q}”.`}
        action={boardKey ? <Link className="fx-btn fx-btn-sm" href={hrefWith("/search", { q })}>Search every board</Link> : <Link className="fx-btn fx-btn-sm" href="/search">Clear the search</Link>} />}
      {emptyPage && (
        <EmptyState filtered title="No results on this page" hint="The results may have changed."
          action={<Link className="fx-btn fx-btn-sm" href={href({ type: selected?.typeId })}>First page</Link>} />
      )}
      {result && result.hits.length > 0 && (
        <ol className="sx-results" aria-label="Results">
          {result.hits.map((h) => {
            const d = details.get(h.recordId);
            return (
              <li key={h.recordId}>
                <Link href={`/records/${h.recordId}`} className="sx-result">
                  <BoardFace id={h.boardId ?? h.typeId} name={h.boardName ?? ""} typeName={h.typeName} size="md" />
                  <span className="sx-result-main">
                    <span className="sx-result-title"><Parts parts={h.titleParts} /></span>
                    <span className="sx-result-meta"><span className="wl-mono">{h.displayId}</span> {h.boardName ? `in ${h.boardName}` : h.typeName}</span>
                    {h.snippet && <span className="sx-result-snippet"><span className="sx-result-field">{h.snippet.fieldName}</span> <Parts parts={h.snippet.parts} /></span>}
                  </span>
                  <span className="sx-result-side">
                    {d?.stage && <ColourChip colour={d.stage.colour} label={d.stage.label} />}
                    {d?.person ? <Avatar name={d.person} size="sm" label={d.person} /> : <span className="sx-result-nobody" aria-hidden />}
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
      )}
      {result && !emptyPage && shownTotal > PAGE && (
        <nav className="wl-row" aria-label="Pages">
          {offset > 0 && <Link className="fx-btn fx-btn-sm" href={href({ offset: Math.max(0, offset - PAGE) })}>Previous</Link>}
          <span className="wl-muted">{offset + 1}–{Math.min(offset + PAGE, shownTotal)} of {shownTotal}</span>
          {offset + PAGE < shownTotal && offset + PAGE <= MAX_SEARCH_OFFSET && <Link className="fx-btn fx-btn-sm" href={href({ offset: offset + PAGE })}>Next</Link>}
        </nav>
      )}
      {!emptyPage && atLimit && <Alert tone="info">You’ve reached the last page available. Narrow your search to see other matches.</Alert>}
    </div>
  );
}
