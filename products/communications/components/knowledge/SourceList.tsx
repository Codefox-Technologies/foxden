"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { rankFuzzy } from "@/packages/brand/react/fuzzy";
import { Highlight } from "@/packages/brand/react/Highlight";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { ToolbarBand, Count } from "@/packages/brand/react/ToolbarBand";
import { Table, THead, TBody, Tr, Th, Td, IdentCell, TableSkeleton } from "@/packages/brand/react/Table";
import { Button, Chip, type ChipTone } from "@/packages/brand/react/controls";
import { Icon, type IconName } from "@/packages/brand/react/icons";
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

const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/** The version that moved this source last: its newest, published or not. */
const newest = (source: KnowledgeSourceSummary): KnowledgeVersion | null =>
  source.latestVersion ?? source.publishedVersion;

/** When that was: what the Updated column prints and the register is ordered by. */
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
    const matched = search.trim() ? rankFuzzy(search, rows, (source) => [source.title]) : [];
    if (matched.length) return matched;
    return [...rows].sort((a, b) => touched(b) - touched(a) || a.title.localeCompare(b.title));
  }, [items, filters, search]);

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
          {`you can read${workspace.inboxes.length ? ` across ${workspace.inboxes.length} ${workspace.inboxes.length === 1 ? "inbox" : "inboxes"}` : ""}`}
        </ScopeLine>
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
                  ? "Add a page or a file. You review its text before any of it can support a reply."
                  : "The people who can manage Support can add approved information to your inboxes."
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
                  <KnowledgeSearch workspace={workspace} sources={items} search={search} setSearch={setSearch} />
                  <FilterMenu facets={facets} value={filters} onValueChange={setFilters} />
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
                            sub={source.page ? "A page in Documents" : version?.filename}
                            mono={!source.page}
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
                            {source.page && source.page.state !== "current" && (
                              <Chip size="sm" tone="warning" icon={<Icon name="alert" size={12} />}>
                                {source.page.state === "changed" ? "Page changed" : "Page gone"}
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
        )}
      </section>
    </>
  );
}
