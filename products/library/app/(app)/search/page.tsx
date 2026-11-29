import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { askOffered } from "@/lib/ask/limits";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { pageFacts } from "@/lib/pages/overview";
import { getPage, recentPages } from "@/lib/pages/queries";
import { listPeople } from "@/lib/people/people";
import { RANKED, SEARCH_LIMIT, type SnippetPart } from "@/lib/search/query";
import { hybridSearch, SEARCH_MODES } from "@/lib/search/hybrid";
import { hybridStatus } from "@/lib/search/hybrid-settings";
import { hitDetails, titleParts } from "@/lib/search/details";
import { Chip } from "@/packages/brand/react/controls";
import { anothersPersonal, canEditPages, getSpace, listSpaces } from "@/lib/spaces/access";
import { CreateLinkedPage } from "@/components/links/CreateLinkedPage";
import { AskBox } from "@/components/ask/AskBox";
import { pageGlyph } from "@/components/kinds";
import { PageRows } from "@/components/pages/PageRows";
import { RenditionLinks } from "@/components/pages/RenditionLinks";
import { PageGlyphIcon } from "@/components/spaces/PageGlyph";
import { Button, Input } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Count } from "@/packages/brand/react/ToolbarBand";
import { PageBand } from "@/components/shell/PageBand";
import { Crumbs } from "@/components/shell/Crumbs";
import { DayMonth } from "@/components/LocalTime";

export const metadata: Metadata = { title: "Search" };

const KINDS = { doc: "Docs", file: "Files", artifact: "Interactive pages" } as const;
const SINCE = { week: ["In the past week", 7], month: ["In the past month", 30], year: ["In the past year", 365] } as const;
type Params = { searchParams: Promise<Record<string, string | string[] | undefined>> };

function Snippet({ parts }: { parts: SnippetPart[] }) {
  if (!parts.length) return null;
  // A match from the middle of a page starts mid-sentence: say that it does.
  const cut = /^\p{Ll}/u.test(parts[0]!.text);
  return <p className="lib-snippet">{cut && "… "}{parts.map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</p>;
}

/** How many spaces the row above the results offers to narrow to; the rest are in Filter. */
const SPACES_OFFERED = 4;

/**
 * Search (§13.1) is for the page whose title you do not know: the palette jumps to a title, this reads every readable
 * page's title, headings, text, tags and file text, and shows each match where it is, with the words that matched,
 * the page it sits under and who changed it last. Title matches come first. The search box is in the head on every
 * state, so it never moves. Before a search it is not a blank screen:
 * the pages this person opened last, and how to say what they mean (a phrase, a word to leave out). The spaces the
 * matches are in are one press above them; space, branch of the tree, kind, author, tag and when it changed are in
 * Filter. The count is of what the reader may open, never more. A GET form, so a search is a link. The best fifty show
 * first and "Show 50 more" adds the next (`shown`, in the link). Under every answer is what to do when it is not the
 * one: ask the question of Ask (§13.2, wherever Ask is offered), search without the filters, or write the page.
 * Where hybrid search is on (0052) pages are also found by meaning, merged with the word ranking, and one found by
 * meaning alone says so; "Match: Words only" (`mode=keyword`) searches by words alone.
 */
export default async function SearchPage({ searchParams }: Params) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const sp = await searchParams;
  const q = textParam(sp.q) ?? "";
  const kind = enumParam(sp.kind, Object.keys(KINDS) as Array<keyof typeof KINDS>);
  const since = enumParam(sp.since, Object.keys(SINCE) as Array<keyof typeof SINCE>);
  // Words and meaning where hybrid search is on (0052); `mode=keyword` asks for words alone.
  const mode = enumParam(sp.mode, SEARCH_MODES);
  const filters = {
    space: textParam(sp.space) ?? "",
    kind: kind ?? "",
    author: textParam(sp.author) ?? "",
    since: since ?? "",
    tag: textParam(sp.tag) ?? "",
    branch: textParam(sp.branch) ?? "",
    mode: mode ?? "",
  };
  const [spaces, people, branch, ask, hybrid, recents] = await Promise.all([
    listSpaces(getDb(), viewer),
    listPeople(getDb(), viewer),
    filters.branch ? getPage(getDb(), viewer, filters.branch) : null,
    askOffered(getDb(), viewer.organisationId),
    hybridStatus(getDb(), viewer.organisationId),
    q ? [] : recentPages(getDb(), viewer),
  ]);
  const space = spaces.find((s) => s.slug === filters.space);
  // How many to show: the best fifty, and fifty more for each "Show 50 more", as far as the ranked ones go.
  const asked = Math.ceil(Number(textParam(sp.shown)) / SEARCH_LIMIT) * SEARCH_LIMIT;
  const limit = Number.isFinite(asked) && asked > SEARCH_LIMIT ? Math.min(asked, RANKED) : SEARCH_LIMIT;
  const results = q
    ? await hybridSearch(getDb(), viewer, q, {
        // A space or branch the reader cannot open narrows to nothing, as one that does not exist.
        spaceId: filters.space ? (space?.id ?? "-") : undefined,
        branchId: filters.branch || undefined,
        kind,
        authorId: filters.author || undefined,
        tag: filters.tag || undefined,
        changedAfter: since ? new Date(Date.now() - SINCE[since][1] * 86_400_000) : undefined,
      }, { limit, mode })
    : null;
  // What each result is, for its icon: a PDF, a Word file, an image, a folder or a doc.
  const [facts, details] = await Promise.all([
    pageFacts(getDb(), viewer, results ? [...results.hits, ...results.notSearchable].map((h) => h.id) : recents.map((p) => p.id)),
    hitDetails(getDb(), viewer, results?.hits.map((h) => h.id) ?? []),
  ]);
  const glyph = (h: { id: string; kind: "doc" | "file" | "artifact" }) => pageGlyph(facts.get(h.id) ?? { kind: h.kind });

  const facets: FilterFacet[] = [
    // An agent's personal space is not one of the viewer's: it is not offered, unless the address names it.
    { name: "space", label: "Space", anyLabel: "Any space", options: spaces.filter((s) => !anothersPersonal(s, viewer) || s.slug === filters.space).map((s) => ({ value: s.slug, label: s.name })) },
    ...(branch ? [{ name: "branch", label: "Under", anyLabel: "Anywhere", options: [{ value: branch.id, label: branch.title }] }] : []),
    { name: "kind", label: "Kind", anyLabel: "Any kind", options: Object.entries(KINDS).map(([value, label]) => ({ value, label })) },
    { name: "author", label: "Author", anyLabel: "Anyone", options: people.map((p) => ({ value: p.id, label: p.name, avatar: p.name })) },
    { name: "since", label: "Changed", anyLabel: "Any time", options: Object.entries(SINCE).map(([value, [label]]) => ({ value, label })) },
    { name: "tag", label: "Tag", options: [], entry: { kind: "text" } },
    // Only where meaning can be searched: elsewhere every search is by words alone, and there is nothing to choose.
    ...(hybrid.state === "on"
      ? [{ name: "mode", label: "Match", anyLabel: "Words and meaning", options: [{ value: "keyword", label: "Words only" }] }]
      : []),
  ];

  const filtered = Object.entries(filters).some(([k, v]) => k !== "mode" && Boolean(v));
  const shown = results?.hits.length ?? 0;
  // The rest of what matched, fifty at a time; the link lands on the first of them.
  const more = results && results.total > shown && shown < RANKED ? Math.min(SEARCH_LIMIT, results.total - shown) : 0;
  const moreHref = `${hrefWith("/search", { q, ...filters, shown: shown + SEARCH_LIMIT })}#hit-${shown + 1}`;
  const summary = !results ? null : results.total === 0 ? "No results" : `${results.total} ${results.total === 1 ? "result" : "results"}`;

  // What the band says, and what names the table it heads.
  const count = !results ? null : results.total === 0 ? "No results" : results.total > shown ? `The best ${shown} of ${results.total} results` : summary;
  // The search itself, in the head on every state of the screen, so it never moves: the words, Search and the one Filter.
  const form = (
    <Form action="/search" className="lib-search-form" role="search" aria-label="Search pages">
      <Input type="search" name="q" defaultValue={q} placeholder="Search every page you can open" aria-label="Search for" autoComplete="off" autoFocus={!q} className="fx-toolbar-grow" data-fx-search />
      <Button type="submit" variant="primary">Search</Button>
      <FilterMenu submitOnChange facets={facets} defaultValue={filters} />
    </Form>
  );
  const note = results && (
    <span className="fx-toolbar-note">
      {results.total === 0 ? (
        "No results"
      ) : results.total > shown ? (
        <>
          The best <Count>{shown}</Count> of {results.total} results
        </>
      ) : (
        <>
          <Count>{results.total}</Count> {results.total === 1 ? "result" : "results"}
        </>
      )}
    </span>
  );

  // The space a followed link's missing page would be written in, checked again here: only one this person may write in.
  const writeSpace = textParam(sp.write) ? await getSpace(getDb(), viewer, { id: textParam(sp.write)! }) : null;
  const writeIn = writeSpace && writeSpace.kind !== "mirrored" && canEditPages(writeSpace) ? { id: writeSpace.id, name: writeSpace.name } : null;
  // Where a page named as the search would be written, when no page is called that: the space searched in, else this
  // person's own (never an agent's personal space they manage beside it, `anothersPersonal`), and only one they may write in.
  const own = [space, spaces.find((s) => s.kind === "personal" && !anothersPersonal(s, viewer))].find((s) => s && s.kind !== "mirrored" && canEditPages(s));
  const sameTitle = results?.hits.find((h) => h.title.trim().toLowerCase() === q.trim().toLowerCase());
  const named = !!sameTitle;
  const startIn = results && !writeIn && own && !named && q.trim().length <= 120 ? { id: own.id, name: own.name } : null;
  // The spaces the matches are in, most matches first, when every match is on the screen (so each count is whole).
  const inSpaces = new Map<string, { name: string; n: number }>();
  for (const h of results?.hits ?? []) inSpaces.set(h.space.slug, { name: h.space.name, n: (inSpaces.get(h.space.slug)?.n ?? 0) + 1 });
  const narrow = space
    ? [{ value: "", label: "Every space" }, { value: space.slug, label: space.name }]
    : results && results.total === shown && inSpaces.size > 1
      ? [
          { value: "", label: <>Every space <Count>{shown}</Count></> },
          ...[...inSpaces].sort((a, b) => b[1].n - a[1].n).slice(0, SPACES_OFFERED).map(([slug, s]) => ({ value: slug, label: <>{s.name} <Count>{s.n}</Count></> })),
        ]
      : null;
  return (
    <div className="lib-page lib-wide">
      <Crumbs items={[{ label: "Search" }]} />
      <PageBand>
        <PageHeader title="Search" description="Find a page by any words in it: its title, its text, or the text of a file." />
        {form}
      </PageBand>
      {/* Arrived by a link to a page not written yet (app/(app)/p/[id]/link): say so, and offer to write it. */}
      {writeIn && q && (
        <div className="lib-banner" role="status">
          {/* A link by title finds its page in its own space; a page of that title elsewhere (moved to a space not every
              reader of the link can open, say) is offered, never claimed as missing. */}
          {sameTitle && sameTitle.space.name !== writeIn.name ? (
            <span>
              No page in {writeIn.name} is called <b>{q}</b>. One in {sameTitle.space.name} is: <Link href={`/p/${sameTitle.id}`}>open it</Link>, or write one here.
            </span>
          ) : (
            <span>
              <b>{q}</b> is not written yet. It would be a page in {writeIn.name}.
            </span>
          )}
          <CreateLinkedPage spaceId={writeIn.id} title={q} />
        </div>
      )}
      {/* One card, as every list is drawn (den canon v9, 7.4): its band says how many matched and narrows them to one
          of the spaces they are in, then what matched. */}
      {results ? (
        // The lists' one grammar (ruling C): the header row, then a row a page, its matching words under its name.
        <Table
          caption={count ?? "Results"}
          className="lib-hit-table"
          layout="fixed"
          stack="line"
          toolbar={
            <div className="fx-toolbar-band lib-search-band">
              {narrow && (
                <nav className="lib-search-spaces" aria-label="Narrow to a space">
                  <SegmentedLinks label="Space" size="sm" options={narrow} value={filters.space} href={(slug) => hrefWith("/search", { q, ...filters, space: slug, branch: slug === filters.space ? filters.branch : "" })} />
                </nav>
              )}
              {note}
            </div>
          }
          footer={
            more ? (
              <nav className="lib-pager" aria-label="More results">
                <Link href={moreHref}>Show {more} more</Link>
              </nav>
            ) : undefined
          }
        >
          <THead>
            <Tr>
              <Th>Page</Th>
              <Th width={200}>Where</Th>
              <Th width={170}>Changed</Th>
            </Tr>
          </THead>
          <TBody>
            {results.hits.length === 0 && (
              // Never a dead end: what to try is said here, and what to do instead is under the card.
              <TableEmpty
                columns={3}
                filtered
                headingLevel={2}
                title={`Nothing matches “${q.length > 60 ? `${q.slice(0, 60)}…` : q}”`}
                hint={filtered ? "The filters may be hiding it. Every word has to be on the page, so fewer words find more." : "Every word has to be on the page, so fewer words find more. Check the spelling too."}
                action={filtered ? <Link className="fx-btn fx-btn-sm" href={`/search?q=${encodeURIComponent(q)}`}>Search without filters</Link> : undefined}
              />
            )}
            {results.hits.map((h, i) => (
              <Tr key={h.id} id={`hit-${i + 1}`} href={`/p/${h.id}`}>
                <Td>
                  <div className="lib-ident">
                    <span className="lib-tile">
                      <PageGlyphIcon glyph={glyph(h)} />
                    </span>
                    <div>
                      <Link href={`/p/${h.id}`} className="lib-ident-name lib-hit-title" title={h.title}>
                        {titleParts(h.title, q).map((p, n) => (p.hit ? <mark key={n}>{p.text}</mark> : <span key={n}>{p.text}</span>))}
                      </Link>
                      {h.matchedBy === "meaning" && (
                        <Chip tone="info" size="sm" className="lib-meaning-chip">By meaning</Chip>
                      )}
                      <Snippet parts={h.snippet} />
                      {/* H8: the one hit for a document, its other formats beside it. */}
                      {h.renditions?.length ? (
                        <p className="fx-hint">
                          Also as: <RenditionLinks renditions={h.renditions} />
                        </p>
                      ) : null}
                    </div>
                  </div>
                </Td>
                <Td>
                  <Link href={`/s/${h.space.slug}`} className="lib-hit-space">{h.space.name}</Link>
                  {details.get(h.id)?.parent && <span className="lib-hit-sub">in {details.get(h.id)!.parent!.title}</span>}
                </Td>
                <Td>
                  <DayMonth at={h.changedAt} />
                  {details.get(h.id)?.by && (
                    <span className="lib-hit-sub lib-hit-by">
                      by {details.get(h.id)!.by}
                      {details.get(h.id)!.ai ? " (AI)" : ""}
                    </span>
                  )}
                </Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      ) : (
        <>
          <div className="lib-search-start">
            {recents.length > 0 && (
              <section className="lib-section" aria-labelledby="search-recent">
                <h2 id="search-recent">Recently opened</h2>
                <PageRows pages={recents} facts={facts} when />
              </section>
            )}
            <section className="lib-section" aria-labelledby="search-how">
              <h2 id="search-how">Say what you mean</h2>
              <dl className="lib-search-tips">
                <div>
                  <dt>discount rules</dt>
                  <dd>Pages with both words, anywhere on the page. Titles come first.</dd>
                </div>
                <div>
                  <dt>&quot;discount rules&quot;</dt>
                  <dd>Those words together, in that order.</dd>
                </div>
                <div>
                  <dt>pricing -draft</dt>
                  <dd>Pages about pricing that do not say draft.</dd>
                </div>
                <div>
                  <dt>renewal or churn</dt>
                  <dd>Pages with either word.</dd>
                </div>
              </dl>
              <p className="lib-note">
                Know the title already? Press <kbd className="fx-kbd">Ctrl K</kbd> anywhere and type it.{ask ? " Have a question rather than a page in mind? Ask answers it from your pages." : ""}
              </p>
              {ask && <AskBox label="Ask a question" />}
            </section>
          </div>
        </>
      )}

      {results?.modeNote && q && <p className="fx-hint lib-measure">{results.modeNote}</p>}

      {results && (ask || startIn || (filtered && shown > 0)) && (
        <section className="lib-section lib-search-next" aria-labelledby="search-next">
          <h2 id="search-next">{shown ? "Not what you were looking for?" : "What you can do instead"}</h2>
          <ul>
            {ask && (
              <li>
                <span>
                  <b>Ask it as a question.</b> Ask reads the pages you can open and writes an answer, with the pages it came from.
                </span>
                {/* Words that read as a question are asked as the drawer opens; a word or two waits in its box to be made one. */}
                <AskBox question={q} asked={q.trim().split(/\s+/).length >= 3} label="Ask" size="sm" />
              </li>
            )}
            {filtered && shown > 0 && (
              <li>
                <span>
                  <b>Look everywhere.</b> This search is narrowed by a filter.
                </span>
                <Link className="fx-btn fx-btn-sm" href={`/search?q=${encodeURIComponent(q)}`}>Search without filters</Link>
              </li>
            )}
            {startIn && (
              <li>
                <span>
                  <b>Write it.</b> No page {space ? `in ${space.name} ` : ""}is called “{q.trim()}” yet. {space ? "Start it there." : `It would be a page in ${startIn.name}.`}
                </span>
                <CreateLinkedPage spaceId={startIn.id} title={q.trim()} />
              </li>
            )}
          </ul>
        </section>
      )}

      {results && results.notSearchable.length > 0 && (
        <section className="lib-section" aria-labelledby="not-searchable">
          <h2 id="not-searchable">Not searchable</h2>
          <p className="lib-note">These files match by name, but their contents could not be read, so they were not searched.</p>
          <ul className="lib-list">
            {results.notSearchable.map((n) => (
              <li key={n.id}>
                <PageGlyphIcon glyph={glyph(n)} />
                <Link href={`/p/${n.id}`}>{n.title}</Link>
                <span className="lib-meta">{n.space.name} · {n.reason}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
