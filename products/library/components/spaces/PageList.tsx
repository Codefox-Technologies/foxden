"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { Input } from "@/packages/brand/react/controls";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";
import { Count, ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { useDebounced } from "@/packages/brand/react/use-debounced";
import type { PageGlyph } from "@/components/kinds";
import { BulkToolbar } from "@/components/bulk/Bulk";
import { PagesBulk, type PagesBulkOptions } from "./PagesBulk";
import { PageTable } from "./PageTable";
import type { SpaceTreeNode } from "./SpaceTree";

const KINDS = { folder: "Folders", doc: "Docs", file: "Files", artifact: "Interactive pages" } as const;
type Kind = keyof typeof KINDS;
const kindOf = (glyph: PageGlyph): Kind => (glyph === "folder" || glyph === "doc" || glyph === "artifact" ? glyph : "file");
/** When it last changed, in search's own words (app/(app)/search/page.tsx). */
const SINCE = { week: ["In the past week", 7], month: ["In the past month", 30], year: ["In the past year", 365] } as const;
type Since = keyof typeof SINCE;

const pages = (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "page" : "pages"}`;

/**
 * A space's or a folder's pages, one card (den canon v9, 7.4; ruling C): the toolbar band (a search named for the
 * place, one Filter by kind and by when it changed, how many on the right), then the dense table. The search narrows
 * the table as you type (owner): a page whose title holds the words shows, with the folders above it unfolded
 * to it; a matching folder with no match inside it still unfolds to all it holds. Its last row, and Enter, search the
 * whole space's text.
 *
 * The address holds what it is narrowed to (`?q=`, `?kind=`, `?since=`), read on arrival and written once the words
 * hold still, replacing the entry (H3): a list narrowed one way is a link, and Back from a page lands on the list as
 * it was left. Every other parameter (an open preview's) stays as it is.
 */
export function PageList({ label, place, space, nodes, storageKey, bulk }: {
  /** The table's name ("Pages in Sales"). */
  label: string;
  /** What the search is named for: the space, or the folder. */
  place: string;
  space: { name: string; slug: string };
  /** Every page under the list's root, at any depth. */
  nodes: readonly SpaceTreeNode[];
  storageKey: string;
  /** Bulk select and its actions, where the person may change the pages (PagesBulk). */
  bulk?: PagesBulkOptions;
}) {
  const params = useSearchParams();
  const [q, setQ] = useState(textParam(params.get("q")) ?? "");
  const [filters, setFilters] = useState<Record<string, string>>({
    kind: enumParam(params.get("kind"), Object.keys(KINDS) as Kind[]) ?? "",
    since: enumParam(params.get("since"), Object.keys(SINCE) as Since[]) ?? "",
  });
  const now = useMemo(() => Date.now(), []);

  const settled = useDebounced(q.trim(), 250);
  useEffect(() => {
    const url = new URL(window.location.href);
    const rest = Object.fromEntries([...url.searchParams.entries()].filter(([k]) => k !== "q" && k !== "kind" && k !== "since"));
    const next = hrefWith(url.pathname, { q: settled, kind: filters.kind, since: filters.since, ...rest });
    // No state of our own: Next copies its own in and syncs useSearchParams (as PreviewProvider writes it).
    if (next !== url.pathname + url.search) window.history.replaceState(null, "", next);
  }, [settled, filters.kind, filters.since]);

  const facets: FilterFacet[] = useMemo(() => {
    const kinds = (Object.keys(KINDS) as Kind[]).filter((k) => nodes.some((n) => kindOf(n.glyph) === k));
    const within = (s: Since) => nodes.filter((n) => n.changedAt && now - Date.parse(n.changedAt) <= SINCE[s][1] * 86_400_000).length;
    return [
      { name: "kind", label: "Kind", anyLabel: "Any kind", options: kinds.map((k) => ({ value: k, label: KINDS[k], hint: String(nodes.filter((n) => kindOf(n.glyph) === k).length) })) },
      { name: "since", label: "Changed", anyLabel: "Any time", options: (Object.keys(SINCE) as Since[]).map((s) => ({ value: s, label: SINCE[s][0], hint: String(within(s)) })) },
    ];
  }, [nodes, now]);

  const words = q.trim().toLocaleLowerCase("en-GB");
  const kind = filters.kind as Kind | "";
  const since = filters.since as Since | "";
  const narrowed = !!(words || kind || since);
  const match = useMemo(
    () =>
      narrowed
        ? (n: SpaceTreeNode) =>
            (!words || n.title.toLocaleLowerCase("en-GB").includes(words)) &&
            (!kind || kindOf(n.glyph) === kind) &&
            (!since || (!!n.changedAt && now - Date.parse(n.changedAt) <= SINCE[since][1] * 86_400_000))
        : undefined,
    [narrowed, words, kind, since, now],
  );
  // What a pick may hold: what the list is narrowed to, or every page (a folder's pages go with it anyway).
  const eligible = useMemo(() => (match ? nodes.filter(match) : nodes).map((n) => n.id), [match, nodes]);
  const found = eligible.length;
  const everywhere = `/search?${new URLSearchParams({ q: q.trim(), space: space.slug })}`;

  return (
    <PagesBulk className="lib-collection" options={bulk} nodes={nodes} eligible={eligible} spaceName={space.name}>
      <PageTable
        label={label}
        nodes={nodes}
        match={match}
        storageKey={storageKey}
        rowActions={bulk ? { spaceId: bulk.spaceId, trashDays: bulk.trashDays, spaceName: space.name, nodes } : undefined}
        toolbar={
          <BulkToolbar>
          <ToolbarBand label={label}>
            <form action="/search" method="get" role="search" aria-label={`Search ${place}`} className="fx-toolbar-grow">
              <input type="hidden" name="space" value={space.slug} />
              <Input type="search" name="q" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${place}`} aria-label={`Search the pages in ${place}`} autoComplete="off" data-fx-search />
            </form>
            <FilterMenu facets={facets} value={filters} onValueChange={setFilters} />
            <span className="fx-toolbar-note" aria-live="polite">
              {narrowed ? (
                <>
                  <Count>{found}</Count> of {pages(nodes.length)}
                </>
              ) : (
                <>
                  <Count>{nodes.length.toLocaleString("en-GB")}</Count> {nodes.length === 1 ? "page" : "pages"}
                </>
              )}
            </span>
          </ToolbarBand>
          </BulkToolbar>
        }
        foot={
          words ? (
            <a className="lib-search-all" href={everywhere}>
              {found ? `Search all of ${space.name} for “${q.trim()}”` : `No title here holds “${q.trim()}”. Search all of ${space.name}`}
            </a>
          ) : null
        }
      />
    </PagesBulk>
  );
}
