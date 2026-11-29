"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { rankFuzzy } from "@/packages/brand/react/fuzzy";
import { Highlight } from "@/packages/brand/react/Highlight";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { Figure, FiguresBand } from "@/packages/brand/react/Figures";
import { ToolbarBand, Count } from "@/packages/brand/react/ToolbarBand";
import { Table, THead, TBody, Tr, Th, Td, IdentCell, TableSkeleton } from "@/packages/brand/react/Table";
import { Menu, MenuButton, MenuContent, MenuRadioGroup, MenuRadioItem } from "@/packages/brand/react/Popover";
import { Button, Chip, type ChipTone } from "@/packages/brand/react/controls";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { VisuallyHidden } from "@/packages/brand/react/Spinner";
import { KnowledgeSearch } from "./KnowledgeSearch";
import type {
  KnowledgeSourceSummary,
  KnowledgeVersion,
  StaffWorkspace,
} from "@/lib/client/types";
import { ErrorNotice } from "../ErrorNotice";
type Publication = Pick<
  KnowledgeVersion,
  "state" | "audience" | "effectiveFrom" | "effectiveUntil"
>;
export function publicationState(version: Publication) {
  if (version.state !== "published")
    return { draft: "Draft", withdrawn: "Withdrawn", superseded: "Superseded" }[
      version.state
    ];
  if (
    version.effectiveUntil &&
    new Date(version.effectiveUntil).getTime() <= Date.now()
  )
    return "Expired";
  if (
    version.effectiveFrom &&
    new Date(version.effectiveFrom).getTime() > Date.now()
  )
    return "Pending effective date";
  return version.audience === "external"
    ? "Available for replies"
    : "Staff only";
}
export type VersionTone =
  | "live"
  | "staff"
  | "scheduled"
  | "draft"
  | "past"
  | "withdrawn";
// The colour a version wears wherever its state is drawn: the timeline dot,
// the search chip, the register's state column. Only "live" is evidence a
// visitor can be given.
export function versionTone(version: Publication): VersionTone {
  const state = publicationState(version);
  if (state === "Available for replies") return "live";
  if (state === "Staff only") return "staff";
  if (state === "Pending effective date") return "scheduled";
  if (state === "Draft") return "draft";
  if (state === "Withdrawn") return "withdrawn";
  return "past";
}

/* The same six states as the suite's six chip tones, so the register, the
   search menu and the version record all wear the library's `Chip` rather than
   the hand-rolled `.knowledge-chip` they each used to. `quiet` for a draft is
   the chassis's own word for "nothing has happened yet"; `neutral` is the plain
   chip, which is what a replaced version should look like. */
const TONE: Record<VersionTone, ChipTone> = {
  live: "success",
  staff: "accent",
  scheduled: "warning",
  draft: "quiet",
  withdrawn: "danger",
  past: "neutral",
};

export const chipTone = (version: Publication): ChipTone => TONE[versionTone(version)];

/* The glyph beside the state word: colour is never the only cue (canon §5.9),
   and three of the six tones differ in hue alone. */
const GLYPH: Record<VersionTone, IconName> = {
  live: "circle-check",
  staff: "lock",
  scheduled: "clock",
  draft: "pencil",
  withdrawn: "ban",
  past: "history",
};

export const chipGlyph = (version: Publication): IconName => GLYPH[versionTone(version)];

/** The state as the library's chip, in the one place every screen reads it from. */
export function StateChip({ version, size = "sm" }: { version: Publication; size?: "default" | "sm" }) {
  return (
    <Chip tone={chipTone(version)} size={size} icon={<Icon name={chipGlyph(version)} size={size === "sm" ? 12 : 14} />}>
      {publicationState(version)}
    </Chip>
  );
}

/* The register is the library's `Table`, stacked below 640px so each source
   becomes one record — its title, its state, and the rest as labelled
   metadata — instead of a list of three stacked lines that had to live in a
   310px column to fit. That column is what made every width below a desktop
   bad: the register and the source could not both have the screen. One at a
   time now, and the way back is the "Back to sources" button the detail pane
   draws.

   The frame is the canon's **collection** composition (§4.1): the head band
   holds the head, the scope line and one strip of figures, and the table owns
   the fold. The search, the filters, the sort and the count sit on the
   library's `ToolbarBand`, so the band and the table's header row wear the
   same whisper of calafate (§7.4) — and the state figures are filter figures
   (§7.1), one filter with two ways in. */

const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

type SortKey = "updated" | "oldest" | "title" | "titleDesc";

/* Canon and the library both rule out a sortable column header outside Fennec
   ("everyone else sorts with a MenuButton of radio items"), which is what the
   two chevron buttons in this header used to be. */
const SORTS: { value: SortKey; label: string }[] = [
  { value: "updated", label: "Recently updated" },
  { value: "oldest", label: "Oldest first" },
  { value: "title", label: "Name A to Z" },
  { value: "titleDesc", label: "Name Z to A" },
];

/** The version that moved this source last: its newest, published or not. */
const newest = (source: KnowledgeSourceSummary): KnowledgeVersion | null =>
  source.latestVersion ?? source.publishedVersion;

/** When that was — what the Updated column prints and the sort orders by. */
const touched = (source: KnowledgeSourceSummary): number => {
  const version = newest(source);
  return version ? Date.parse(version.publishedAt ?? version.createdAt) : 0;
};

/** The version a row reports on: what answers now, or the newest draft. */
const answering = (source: KnowledgeSourceSummary) => source.publishedVersion ?? source.latestVersion;

const NO_FILTERS = { inbox: "", audience: "", state: "" };

export function SourceList({
  workspace,
  items,
  loading,
  error,
  retry,
  more,
  loadMore,
  busy,
}: {
  workspace: StaffWorkspace;
  items: KnowledgeSourceSummary[];
  loading: boolean;
  error: string;
  retry: () => void;
  more: boolean;
  loadMore: () => void;
  busy: boolean;
}) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<Record<string, string>>(NO_FILTERS);
  const [sort, setSort] = useState<SortKey>("updated");
  const inboxName = (id: string) =>
    workspace.inboxes.find((inbox) => inbox.id === id)?.name ?? "Inbox";

  const kept = useMemo(() => {
    const narrows = (source: KnowledgeSourceSummary) => {
      const version = answering(source);
      if (filters.inbox && source.inboxId !== filters.inbox) return false;
      if (filters.audience && version?.audience !== filters.audience) return false;
      if (filters.state && (!version || versionTone(version) !== filters.state)) return false;
      return true;
    };
    const rows = items.filter(narrows);
    // A typed question rarely matches a title; then the register stays whole
    // and the search menu's passages carry the answer, as it did when this was
    // a 310px column. So only a filter can empty it. Titles only — finding a
    // source by its inbox is what the Inbox facet is for now.
    const matched = search.trim() ? rankFuzzy(search, rows, (source) => [source.title]) : [];
    if (matched.length) return matched;
    const byName = (a: KnowledgeSourceSummary, b: KnowledgeSourceSummary) => a.title.localeCompare(b.title);
    return [...rows].sort((a, b) => {
      if (sort === "title") return byName(a, b);
      if (sort === "titleDesc") return byName(b, a);
      const by = touched(a) - touched(b);
      return (sort === "oldest" ? by : -by) || byName(a, b);
    });
  }, [items, filters, search, sort]);

  /* One cell per state the register can be filtered by, so the strip is four
     filter figures and nothing else (canon §4.5, §7.1). */
  const counted = useMemo(() => {
    const tally = { live: 0, staff: 0, scheduled: 0, draft: 0, withdrawn: 0, past: 0 };
    for (const source of items) {
      const version = answering(source);
      if (version) tally[versionTone(version)] += 1;
    }
    return tally;
  }, [items]);

  const facets = useMemo<FilterFacet[]>(
    () => [
      {
        name: "inbox",
        label: "Inbox",
        options: workspace.inboxes.map((inbox) => ({
          value: inbox.id,
          label: inbox.name,
          hint: items.filter((source) => source.inboxId === inbox.id).length,
        })),
      },
      {
        name: "audience",
        label: "Audience",
        options: [
          { value: "external", label: "External" },
          { value: "internal", label: "Internal" },
        ],
      },
      {
        name: "state",
        label: "State",
        options: [
          { value: "live", label: "Available for replies", hint: counted.live },
          { value: "staff", label: "Staff only", hint: counted.staff },
          { value: "scheduled", label: "Scheduled", hint: counted.scheduled },
          { value: "draft", label: "Draft", hint: counted.draft },
          { value: "withdrawn", label: "Withdrawn", hint: counted.withdrawn },
          { value: "past", label: "Replaced or expired", hint: counted.past },
        ],
      },
    ],
    [items, workspace.inboxes, counted],
  );

  // Only a filter empties the register (see `kept` above), so only a filter
  // makes the empty state a "no match" rather than a "nothing here yet".
  const narrowed = Object.values(filters).some(Boolean);
  const admin = workspace.user.role === "admin";
  const addSource = () => router.push("/knowledge?source=new", { scroll: false });
  const pressState = (state: string) =>
    setFilters((current) => ({ ...current, state: current.state === state ? "" : state }));
  const addButton = admin ? (
    <Button type="button" variant="primary" onClick={addSource}>
      <Icon name="plus" />
      Add source
    </Button>
  ) : null;

  return (
    <>
      <HeadBand>
        <PageHeader
          title="Knowledge"
          description="Approved information for your team’s conversations. External sources support replies; internal sources stay with staff."
          actions={addButton}
        />
        <ScopeLine
          icon={<Icon name="book-open" />}
          scope={`All ${items.length} ${items.length === 1 ? "source" : "sources"}`}
        >
          {`you can read${workspace.inboxes.length ? ` across ${workspace.inboxes.length} ${workspace.inboxes.length === 1 ? "inbox" : "inboxes"}` : ""} · each counted by the version that answers for it`}
        </ScopeLine>
        <FiguresBand label="Sources by the state of the version that answers for them">
          <Figure
            name="Available for replies"
            value={counted.live}
            unit={counted.live === 1 ? "source" : "sources"}
            detail="External text the assistant may cite now"
            pressed={filters.state === "live"}
            onPress={() => pressState("live")}
          />
          <Figure
            name="Staff only"
            value={counted.staff}
            detail="Published, and never used as reply evidence"
            pressed={filters.state === "staff"}
            onPress={() => pressState("staff")}
          />
          <Figure
            name="Waiting on a date"
            value={counted.scheduled}
            detail="Published with an effective date still ahead"
            tone={counted.scheduled ? "attention" : "plain"}
            pressed={filters.state === "scheduled"}
            onPress={() => pressState("scheduled")}
          />
          <Figure
            name="Drafts to review"
            value={counted.draft}
            detail="Imported, not yet approved by a manager"
            tone={counted.draft ? "attention" : "plain"}
            pressed={filters.state === "draft"}
            onPress={() => pressState("draft")}
          />
        </FiguresBand>
      </HeadBand>
      <section className="page" aria-label="Sources">
        {error && (
          <ErrorNotice retryLabel="Try again" onRetry={retry}>
            {error}
          </ErrorNotice>
        )}
        {!loading && !kept.length ? (
          <EmptyState
            filtered={narrowed}
            title={narrowed ? "No source matches that" : "No sources yet"}
            hint={
              narrowed
                ? "Widen the filters to see the whole register."
                : admin
                  ? "Import a text, Markdown or PDF file. You review the extracted text before any of it can support a reply."
                  : "The people who can manage Culpeo can add approved information to your inboxes."
            }
            // The header already carries Add source; a second identical
            // primary on the same screen is one action said twice (canon §6).
            action={
              narrowed ? (
                <Button type="button" onClick={() => setFilters(NO_FILTERS)}>
                  Clear filters
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <Table
              caption="Every source you can read, with the state of the version that answers for it"
              stack
              wide
              footer={
                more ? (
                  <div className="knowledge-more">
                    <Button type="button" loading={busy} loadingLabel="Loading sources…" onClick={loadMore}>
                      Load more sources
                    </Button>
                  </div>
                ) : undefined
              }
              toolbar={
                <ToolbarBand label="Find sources">
                  <KnowledgeSearch
                    workspace={workspace}
                    sources={items}
                    search={search}
                    setSearch={setSearch}
                  />
                  <FilterMenu facets={facets} value={filters} onValueChange={setFilters} />
                  <Menu>
                    <MenuButton
                      label={
                        <>
                          <Icon name="arrow-down-wide-narrow" />
                          <VisuallyHidden>Sort sources</VisuallyHidden>
                        </>
                      }
                      value={SORTS.find((one) => one.value === sort)?.label}
                    />
                    <MenuContent>
                      <MenuRadioGroup value={sort} onValueChange={(next) => setSort(next as SortKey)}>
                        {SORTS.map((one) => (
                          <MenuRadioItem key={one.value} value={one.value}>
                            {one.label}
                          </MenuRadioItem>
                        ))}
                      </MenuRadioGroup>
                    </MenuContent>
                  </Menu>
                  <p className="fx-toolbar-note" role="status">
                    <Count>{kept.length}</Count> of {items.length} shown
                  </p>
                </ToolbarBand>
              }
            >
              <THead>
                <Tr>
                  <Th>Source</Th>
                  <Th width={160}>Inbox</Th>
                  <Th width={110}>Audience</Th>
                  <Th width={230}>State</Th>
                  <Th numeric width={90}>
                    Version
                  </Th>
                  <Th width={130}>Updated</Th>
                </Tr>
              </THead>
              <TBody>
                {loading ? (
                  <TableSkeleton columns={6} rows={6} />
                ) : (
                  kept.map((source) => {
                    const version = answering(source);
                    const moved = newest(source);
                    const draft =
                      source.publishedVersion && source.latestVersion?.state === "draft";
                    return (
                      <Tr key={source.id}>
                        <Td>
                          <IdentCell
                            title={
                              <Link href={`/knowledge?source=${source.id}`}>
                                <Highlight text={source.title} query={search} />
                              </Link>
                            }
                            titleText={source.title}
                            sub={version?.filename}
                            mono
                          />
                        </Td>
                        <Td label="Inbox">{inboxName(source.inboxId)}</Td>
                        <Td label="Audience">
                          {version?.audience === "internal" ? "Internal" : "External"}
                        </Td>
                        <Td label="State">
                          <span className="knowledge-states">
                            {version ? (
                              <StateChip version={version} />
                            ) : (
                              <Chip size="sm" tone="quiet">
                                No versions
                              </Chip>
                            )}
                            {/* A published source with a newer draft is the one state two
                                chips have to say: what answers now, and what is waiting. */}
                            {draft && (
                              <Chip size="sm" tone="quiet" icon={<Icon name="pencil" size={12} />}>
                                New draft
                              </Chip>
                            )}
                          </span>
                        </Td>
                        <Td numeric label="Version">
                          {version ? `v${version.number}` : ""}
                        </Td>
                        <Td label="Updated">
                          {moved ? day(moved.publishedAt ?? moved.createdAt) : ""}
                        </Td>
                      </Tr>
                    );
                  })
                )}
              </TBody>
            </Table>
          </>
        )}
      </section>
    </>
  );
}
