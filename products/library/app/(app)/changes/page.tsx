import type { Metadata } from "next";
import Link from "next/link";
import { formatRelativeTime } from "@codefox/shared/format";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { CHANGE_AUTHORS, CHANGE_PERIODS, CHANGES_PAGE, listChanges, type ChangePeriod } from "@/lib/pages/changes";
import { pageFacts } from "@/lib/pages/overview";
import { pageGlyph } from "@/components/kinds";
import { ExactTitle } from "@/components/LocalTime";
import { Crumbs } from "@/components/shell/Crumbs";
import { PageBand } from "@/components/shell/PageBand";
import { PageGlyphIcon } from "@/components/spaces/PageGlyph";
import { Chip } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { FilterPicker } from "@/packages/brand/react/Filter";
import { Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Count } from "@/packages/brand/react/ToolbarBand";

export const metadata: Metadata = { title: "What changed" };

const PERIODS: Record<ChangePeriod, { tab: string; words: string }> = {
  week: { tab: "This week", words: "in the past week" },
  month: { tab: "This month", words: "in the past 30 days" },
  quarter: { tab: "Three months", words: "in the past 90 days" },
};
const WROTE = { "": "Anyone", people: "People", ai: "AI" } as const;
/** Who wrote it, inside the head's sentence, when the list is narrowed to it. */
const WROTE_WORDS = { people: " by people", ai: " by an AI" } as const;
/** How many spaces the row over the list offers to narrow to; the rest are one picker beside them. */
const SPACES_OFFERED = 5;

type Params = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * What changed (owner: Home's "See all" opened the graph, which lists nothing): Home's "What happened
 * this week" carried on as a list, newest first: every page this person can open that was written or edited in the
 * period, with who wrote it last, whether that was an AI, whether the page is new, where it lives and when. The tabs
 * choose the period; the row over the list narrows it to one space and to what people or an AI wrote. A GET screen, so
 * every state is a link, and "Show 50 more" adds the next (`shown`). Read by lib/pages/changes.ts, under the reader's
 * own rights.
 */
export default async function ChangesPage({ searchParams }: Params) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const sp = await searchParams;
  const period = enumParam(sp.period, Object.keys(CHANGE_PERIODS) as ChangePeriod[]) ?? "week";
  const by = enumParam(sp.by, CHANGE_AUTHORS);
  const space = textParam(sp.space) ?? "";
  const asked = Math.ceil(Number(textParam(sp.shown)) / CHANGES_PAGE) * CHANGES_PAGE;
  const limit = Number.isFinite(asked) && asked > CHANGES_PAGE ? Math.min(asked, 500) : CHANGES_PAGE;
  const changes = await listChanges(getDb(), viewer, { period, by, space: space || undefined, limit });
  const facts = await pageFacts(getDb(), viewer, changes.rows.map((r) => r.id));
  const state = { period: period === "week" ? "" : period, by: by ?? "", space };
  const shown = changes.rows.length;
  const more = Math.min(CHANGES_PAGE, changes.total - shown);
  const everywhere = changes.spaces.reduce((n, s) => n + s.changed, 0);
  const narrowed = Boolean(by || space);
  const { words } = PERIODS[period];
  // The head says what the list shows: narrowed, its own count in its own words, with how many changed in all after it
  // (it said "56 pages ... were written or edited" over a narrowed list that showed none).
  const spaceName = changes.spaces.find((s) => s.slug === space)?.name;
  const what = `${by ? WROTE_WORDS[by] : ""}${space ? ` in ${spaceName ?? "that space"}` : ""}`;
  const headline = !everywhere
    ? `Nothing you can open was written or edited ${words}.`
    : !narrowed
      ? `${everywhere.toLocaleString("en-GB")} ${everywhere === 1 ? "page you can open was" : "pages you can open were"} written or edited ${words}. The newest come first.`
      : changes.total
        ? `${changes.total.toLocaleString("en-GB")} ${changes.total === 1 ? "page was" : "pages were"} written or edited${what} ${words}, of ${everywhere.toLocaleString("en-GB")} you can open.`
        : `Nothing was written or edited${what} ${words}. ${everywhere.toLocaleString("en-GB")} ${everywhere === 1 ? "page" : "pages"} you can open changed in all.`;
  // The spaces past the first few are one picker, so every space with changes can be chosen (the chosen one among them
  // is shown in the row too).
  const offered = changes.spaces.slice(0, SPACES_OFFERED);
  const rest = changes.spaces.slice(SPACES_OFFERED);
  const chosenRest = rest.find((s) => s.slug === space);
  return (
    <div className="lib-page lib-wide">
      <Crumbs items={[{ label: "Home", href: "/" }, { label: "What changed" }]} />
      <PageBand>
        <PageHeader
          title="What changed"
          description={headline}
        />
        <SegmentedLinks
          label="Period"
          variant="underline"
          value={period}
          options={(Object.keys(PERIODS) as ChangePeriod[]).map((p) => ({ value: p, label: PERIODS[p].tab }))}
          href={(p) => hrefWith("/changes", { ...state, period: p === "week" ? "" : p })}
        />
      </PageBand>
      <Table
        caption={`Pages that changed ${words}`}
        className="lib-hit-table"
        layout="fixed"
        stack="line"
        toolbar={
          everywhere > 0 ? (
            <div className="fx-toolbar-band lib-search-band">
              {changes.spaces.length > 1 && (
                <nav className="lib-search-spaces" aria-label="Narrow to a space">
                  <SegmentedLinks
                    label="Space"
                    size="sm"
                    value={space}
                    options={[
                      { value: "", label: "Every space" },
                      ...[...offered, ...(chosenRest ? [chosenRest] : [])].map((s) => ({ value: s.slug, label: <>{s.name} <Count>{s.changed}</Count></> })),
                    ]}
                    href={(slug) => hrefWith("/changes", { ...state, space: slug })}
                  />
                  {rest.length > 0 && (
                    <form action="/changes" aria-label="Narrow to another space">
                      {state.period && <input type="hidden" name="period" value={state.period} />}
                      {state.by && <input type="hidden" name="by" value={state.by} />}
                      <FilterPicker
                        label="More spaces"
                        name="space"
                        submitOnChange
                        anyLabel={null}
                        defaultValue={chosenRest?.slug ?? ""}
                        options={rest.map((s) => ({ value: s.slug, label: s.name, hint: String(s.changed) }))}
                      />
                    </form>
                  )}
                </nav>
              )}
              <nav aria-label="Narrow to who wrote it">
                <SegmentedLinks label="Written by" size="sm" value={by ?? ""} options={Object.entries(WROTE).map(([value, label]) => ({ value, label }))} href={(who) => hrefWith("/changes", { ...state, by: who })} />
              </nav>
              <span className="fx-toolbar-note">
                {changes.total > shown ? (
                  <>
                    The newest <Count>{shown}</Count> of {changes.total}
                  </>
                ) : (
                  <>
                    <Count>{changes.total}</Count> {changes.total === 1 ? "page" : "pages"}
                  </>
                )}
              </span>
            </div>
          ) : undefined
        }
        footer={
          more > 0 ? (
            <nav className="lib-pager" aria-label="More changes">
              <Link href={`${hrefWith("/changes", { ...state, shown: shown + CHANGES_PAGE })}#change-${shown + 1}`}>Show {more} more</Link>
            </nav>
          ) : undefined
        }
      >
        <THead>
          <Tr>
            {/* The page's name takes what the three short columns leave: at a tablet's or a laptop's width, most. */}
            <Th>Page</Th>
            <Th width={160}>Written by</Th>
            <Th width={160}>Where</Th>
            <Th width={130}>When</Th>
          </Tr>
        </THead>
        <TBody>
          {changes.rows.length === 0 && (
            <TableEmpty
              columns={4}
              filtered={narrowed}
              headingLevel={2}
              title={narrowed ? "Nothing like that changed" : `Nothing changed ${words}`}
              hint={narrowed ? "Look in every space, by anyone, or over a longer period." : period === "quarter" ? "New and edited pages show up here as they are written." : "Look further back, or start a page: it shows up here as soon as it is written."}
              action={
                narrowed ? (
                  <Link className="fx-btn fx-btn-sm" href={hrefWith("/changes", { period: state.period })}>Show everything</Link>
                ) : period !== "quarter" ? (
                  <Link className="fx-btn fx-btn-sm" href={hrefWith("/changes", { period: period === "week" ? "month" : "quarter" })}>{period === "week" ? "Look at this month" : "Look at three months"}</Link>
                ) : undefined
              }
            />
          )}
          {changes.rows.map((r, i) => (
            <Tr key={r.id} id={`change-${i + 1}`} href={`/p/${r.id}`}>
              <Td>
                <div className="lib-ident">
                  <span className="lib-tile">
                    <PageGlyphIcon glyph={pageGlyph(facts.get(r.id) ?? { kind: "doc" })} />
                  </span>
                  <div className="lib-change-name">
                    <Link href={`/p/${r.id}`} className="lib-ident-name" title={r.title}>{r.title}</Link>
                    {r.isNew && <Chip tone="accent" size="sm">New</Chip>}
                  </div>
                </div>
              </Td>
              <Td>
                {r.by ?? "Someone no longer here"}
                {r.ai && <> <Chip tone="quiet" size="sm">AI</Chip></>}
              </Td>
              <Td>
                <Link href={`/s/${r.spaceSlug}`} className="lib-hit-space">{r.spaceName}</Link>
              </Td>
              <Td>
                <ExactTitle at={r.at}>{formatRelativeTime(r.at)}</ExactTitle>
              </Td>
            </Tr>
          ))}
        </TBody>
      </Table>
    </div>
  );
}
