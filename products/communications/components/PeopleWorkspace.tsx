"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { levelChip, ROLE_COPY } from "@codefox/shared/access";
import { clockTime, formatRelativeTime } from "@codefox/shared/format";
import { ApiError, errorMessage } from "@/lib/client/api";
import { usePoll } from "@/lib/client/poll";
import { readChoice, writeChoice } from "@/packages/brand/react/storage";
import { rankFuzzy } from "@/packages/brand/react/fuzzy";
import type { PeopleOverview, PersonStats, StaffWorkspace } from "@/lib/client/types";
import { WorkspaceGate } from "./WorkspaceGate";
import { AppShell } from "./AppShell";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Sparkline } from "@/packages/brand/react/Charts";
import { ChartFrame } from "@/packages/brand/react/ChartFrame";
import { Card, CardBody } from "@/packages/brand/react/controls";
import { figurePressed, pressFigure } from "@/packages/brand/react/den-v9";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { Figure, Tiles } from "@/packages/brand/react/Figures";
import { FilterMenu, Segmented, type FilterFacet } from "@/packages/brand/react/Filter";
import { HeadBand, KeyFacts, ScopeLine } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { SearchInput } from "@/packages/brand/react/inputs";
import { Urgency } from "@/packages/brand/react/Marks";
import { personHueMap } from "@/packages/brand/react/person-hues";
import { Menu, MenuButton, MenuContent, MenuRadioGroup, MenuRadioItem } from "@/packages/brand/react/Popover";
import { Loading, SkeletonTable, SkeletonTiles } from "@/packages/brand/react/Skeleton";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Count, ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { ProductMark } from "@/packages/brand/react/Lockup";
import { Leaderboard, METRICS, type Metric } from "./Leaderboard";
import "./people.css";
import { ErrorNotice } from "./ErrorNotice";

const VIEW_KEY = "communications:people-view";
const DAY = 86_400_000;

/** The windows the "Last active" facet offers, against `lastActiveAt`. */
const WINDOWS: Record<string, number> = { "24h": DAY, "7d": 7 * DAY };

type SortKey = "name" | "open" | "waitingLong" | "replies" | "notes" | "resolved" | "lastActiveAt";

/* Only Fennec sorts by column (AGENTS.md, "List pages"); every other product
   sorts from a menu of radio items, so each option carries its own direction
   rather than a header the reader has to press twice. A name reads A→Z; every
   count reads highest first. */
const SORTS: [SortKey, string][] = [
  ["open", "Most open"],
  ["waitingLong", "Longest kept waiting"],
  ["replies", "Most replies"],
  ["resolved", "Most resolved"],
  ["notes", "Most notes"],
  ["lastActiveAt", "Most recently active"],
  ["name", "Name, A to Z"],
];

function ago(iso: string | null, now: number): string {
  return iso ? `Active ${formatRelativeTime(iso, { now, style: "narrow" })}` : "No replies yet";
}

const sortValue = (person: PersonStats, key: SortKey): string | number =>
  key === "name"
    ? person.name
    : key === "lastActiveAt"
      ? (person.lastActiveAt ? Date.parse(person.lastActiveAt) : 0)
      : person[key];

function compare(a: PersonStats, b: PersonStats, key: SortKey): number {
  const x = sortValue(a, key);
  const y = sortValue(b, key);
  const by = typeof x === "string" ? x.localeCompare(y as string) : (y as number) - x;
  // Name breaks every tie, so switching the sort never reshuffles the equals.
  return by || a.name.localeCompare(b.name);
}

function narrows(person: PersonStats, values: Record<string, string>, now: number): boolean {
  if (values.role && person.role !== values.role) return false;
  if (values.load === "open" && person.open === 0) return false;
  if (values.load === "waiting" && person.waitingLong === 0) return false;
  if (values.load === "clear" && person.open > 0) return false;
  if (values.active) {
    const since = person.lastActiveAt ? now - Date.parse(person.lastActiveAt) : null;
    if (values.active === "never") return since === null;
    if (since === null || since > WINDOWS[values.active]) return false;
  }
  return true;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** A count that is zero is still a count: muted, never absent. */
const count = (value: number) => (value ? value : <span className="people-zero">0</span>);

export function PeopleWorkspace() {
  return <WorkspaceGate>{(workspace) => <PeopleSession workspace={workspace} />}</WorkspaceGate>;
}

function PeopleSession({ workspace }: { workspace: StaffWorkspace }) {
  const router = useRouter();
  const [refresh, setRefresh] = useState(0);
  // Aggregates over a week of messages: a slower beat than the inbox's 2s list poll.
  const people = usePoll<PeopleOverview>("/people", refresh, {}, 30_000);
  const [sort, setSort] = useState<SortKey>("open");
  const [filters, setFilters] = useState<Record<string, string>>({ role: "", load: "", active: "" });
  const [search, setSearch] = useState("");
  const [metric, setMetric] = useState<Metric>("replies");
  // Table or leaderboard is a per-browser preference, like the rail's collapse.
  const [view, setView] = useState<"table" | "board">("table");
  useEffect(() => {
    if (readChoice(VIEW_KEY, ["board"])) setView("board");
  }, []);
  const chooseView = (next: "table" | "board") => {
    setView(next);
    writeChoice(VIEW_KEY, next);
  };
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (people.error instanceof ApiError && people.error.status === 401) router.replace("/login");
  }, [people.error, router]);

  const data = people.data;
  const meId = workspace.user.id;
  const all = useMemo(() => data?.people ?? [], [data?.people]);
  const windowDays = data?.windowDays ?? 7;

  /* Each option carries how many people it would leave, counted against the
     other facets as they stand — a facet whose every option says 0 is a dead
     end the operator can see before pressing it. */
  const facets = useMemo<FilterFacet[]>(() => {
    const left = (name: string, value: string) =>
      all.filter((person) => narrows(person, { ...filters, [name]: value }, now)).length;
    const facet = (name: string, label: string, options: [string, string][]): FilterFacet => ({
      name,
      label,
      options: options.map(([value, text]) => ({ value, label: text, hint: left(name, value) })),
    });
    return [
      facet("role", "Role", [
        ["admin", ROLE_COPY.admin.chip],
        ["member", ROLE_COPY.member.chip],
      ]),
      facet("load", "Load", [
        ["open", "Holding something"],
        ["waiting", "Someone waiting 1h+"],
        ["clear", "Nothing open"],
      ]),
      facet("active", "Last active", [
        ["24h", "In the last day"],
        ["7d", `In the last ${windowDays} days`],
        ["never", "Never replied"],
      ]),
    ];
  }, [all, filters, now, windowDays]);

  const narrowed = Object.values(filters).some(Boolean) || search.trim() !== "";
  const rows = useMemo(() => {
    const kept = all.filter((person) => narrows(person, filters, now));
    // A typed name ranks; without one the chosen order governs the list.
    const matched = search.trim() ? rankFuzzy(search, kept, (person) => [person.name, person.email]) : null;
    return matched ?? [...kept].sort((a, b) => compare(a, b, sort));
  }, [all, filters, now, search, sort]);

  // A hue is the person's and is the same in every den product; on this
  // surface no two people share one (canon §5.10, §7.9). Resolved over the
  // whole team in the order they are listed, so narrowing the table never
  // repaints anybody.
  const hues = useMemo(() => personHueMap(all.map((person) => ({ id: person.id }))), [all]);

  const clear = () => {
    setFilters({ role: "", load: "", active: "" });
    setSearch("");
  };

  /* One filter, two ways in (canon §7.1): the figure shows pressed while its
     filter holds, however it was set, and pressing it again clears it. The
     table is where the filter acts, so pressing it from the leaderboard
     brings the table back. */
  const waitingPressed = figurePressed(filters, "load", "waiting");
  /* The team's figure counts every conversation kept waiting; a row below
     counts only the ones its person is holding. An unassigned conversation is
     in the first and in no row at all, so the tile says the split rather than
     letting the two disagree in silence. */
  const heldWaiting = all.reduce((sum, person) => sum + person.waitingLong, 0);
  const pressWaiting = () => {
    setFilters(pressFigure(filters, "load", "waiting"));
    chooseView("table");
  };

  const team = data?.team;

  return (
    <AppShell workspace={workspace}>
      <div className="page-scroll">
        <HeadBand>
          <PageHeader
            title="People"
            description={
              !team
                ? "Who is holding what, and the last days of work across the inboxes you can see."
                : team.open === 0
                  ? "Nothing is open across the team: every conversation these inboxes hold has been resolved."
                  : `${plural(team.open, "conversation is", "conversations are")} open across the team, ${team.unassigned} of them with nobody holding ${team.unassigned === 1 ? "it" : "them"}.`
            }
            actions={
              <Segmented
                label="Show people as"
                className="people-view"
                value={view}
                onValueChange={(next) => chooseView(next as typeof view)}
                options={[
                  { value: "table", label: "Table", icon: <Icon name="layout-list" /> },
                  { value: "board", label: "Leaderboard", icon: <Icon name="trophy" /> },
                ]}
              />
            }
          />
          <ScopeLine icon={<Icon name="users" />} scope="Every inbox you can see">
            {`, everyone who can be assigned a conversation · live, updated ${clockTime(now)} · replies, notes and resolutions count the last ${windowDays} days · a visitor kept waiting over 1 hour is late`}
          </ScopeLine>

          {team && (
            <Tiles label={`The team's load, and the last ${windowDays} days`}>
              {/* The lead: the queue the whole page divides up. */}
              <Figure
                lead
                icon={<Icon name="inbox" />}
                name="Open"
                value={team.open}
                unit="not resolved"
                href="/inbox?status=unresolved"
                detail="Everything still open, whoever is holding it"
                foot={data!.agent.holding ? `${plural(data!.agent.holding, "conversation is", "conversations are")} with the agent` : "None of them with the agent"}
              />
              <Figure
                name="Unassigned"
                value={team.unassigned}
                unit={team.unassigned === 1 ? "conversation" : "conversations"}
                tone={team.unassigned ? "attention" : "plain"}
                href="/inbox?assigned=unassigned&status=unresolved&handled=people"
                detail={team.unassigned ? "Nobody is holding these, so nobody below is counting them" : "Everything has an owner"}
              />
              <Figure
                name="Waiting over 1 hour"
                value={team.waitingLong}
                unit={team.waitingLong === 1 ? "conversation" : "conversations"}
                tone={team.waitingLong ? "urgent" : "plain"}
                pressed={waitingPressed}
                onPress={pressWaiting}
                detail={
                  team.waitingLong
                    ? `${heldWaiting} held by someone below, ${team.waitingLong - heldWaiting} by nobody`
                    : "Nobody is being kept waiting"
                }
              />
              <Figure
                name="Replies"
                value={team.replies}
                unit="sent by people"
                detail={`Over the last ${windowDays} days, the agent's own not counted`}
              />
            </Tiles>
          )}
        </HeadBand>

        <div className="page">
          {!!people.error && !data && (
            <ErrorNotice retryLabel="Try again" onRetry={() => setRefresh((n) => n + 1)}>
              {errorMessage(people.error)}
            </ErrorNotice>
          )}
          {!data && !people.error && (
            <Loading label="Loading people">
              <SkeletonTiles count={4} />
              <SkeletonTable columns={5} rows={6} />
            </Loading>
          )}

          {data && (
            <>
              <Card
                className="people-agent"
                title={
                  <>
                    <ProductMark app="communications" size={18} className="brand-mark" />
                    Agent
                  </>
                }
                subtitle="Answers from approved knowledge"
                actions={
                  <Link className="fx-btn fx-btn-sm" href="/inbox?handled=agent&status=unresolved">
                    {data.agent.holding} holding now
                  </Link>
                }
              >
                <CardBody className="people-agent-body">
                  <KeyFacts
                    columns={2}
                    items={[
                      { label: `Sent on its own, last ${windowDays} days`, value: data.agent.replies, figure: true },
                      { label: "Handed to a person", value: data.agent.handoffs, figure: true, tone: data.agent.handoffs ? "attention" : undefined },
                    ]}
                  />
                  <div>
                    <ChartFrame height={40}>
                      {(width) => (
                        <Sparkline
                          label={`Agent replies per day, last ${windowDays} days`}
                          values={data.agent.daily}
                          width={width}
                          height={40}
                          today
                          zeroBaseline
                        />
                      )}
                    </ChartFrame>
                    <p className="people-spark-caption">
                      {/* Day buckets are calendar days; the counts above are a rolling window, so no weekly total here to disagree with them. */}
                      <span>Replies per day</span>
                      <span>
                        <strong>{data.agent.daily[data.agent.daily.length - 1] ?? 0}</strong> today
                      </span>
                    </p>
                  </div>
                </CardBody>
              </Card>

              {view === "board" ? (
                <section className="people-section" aria-label={`Last ${windowDays} days`}>
                  <ToolbarBand label="Leaderboard">
                    <Segmented
                      label="Rank by"
                      size="sm"
                      value={metric}
                      onValueChange={(next) => setMetric(next as Metric)}
                      options={METRICS.map(([value, label]) => ({ value, label }))}
                    />
                  </ToolbarBand>
                  <Leaderboard people={all} metric={metric} meId={meId} windowDays={windowDays} hues={hues} />
                </section>
              ) : rows.length === 0 ? (
                <EmptyState
                  filtered={narrowed}
                  title={narrowed ? "Nobody matches that" : "No teammates yet"}
                  hint={
                    narrowed
                      ? "Widen the filters, or clear the search to see everyone again."
                      : "Add your team, then send someone a channel link so the first conversation has somewhere to land."
                  }
                  action={
                    narrowed ? (
                      <button type="button" className="fx-btn" onClick={clear}>
                        Clear filters
                      </button>
                    ) : workspace.user.role === "admin" ? (
                      <Link className="fx-btn fx-btn-primary" href="/settings?tab=staff">
                        Add your team
                      </Link>
                    ) : undefined
                  }
                />
              ) : (
                <Table
                  className="people-table"
                  caption={`Teammates, what they are holding and their last ${windowDays} days of work`}
                  stack
                  toolbar={
                    <ToolbarBand label="Find and order people">
                      <SearchInput
                        className="fx-toolbar-grow people-search"
                        aria-label="Search people by name or email"
                        placeholder="Search people"
                        value={search}
                        onValueChange={setSearch}
                      />
                      <FilterMenu facets={facets} value={filters} onValueChange={setFilters} />
                      <Menu>
                        <MenuButton label="Sort" value={SORTS.find(([key]) => key === sort)![1]} />
                        <MenuContent>
                          <MenuRadioGroup value={sort} onValueChange={(next) => setSort(next as SortKey)}>
                            {SORTS.map(([key, label]) => (
                              <MenuRadioItem key={key} value={key}>
                                {label}
                              </MenuRadioItem>
                            ))}
                          </MenuRadioGroup>
                        </MenuContent>
                      </Menu>
                      <Count>
                        {rows.length} of {all.length}
                      </Count>
                    </ToolbarBand>
                  }
                >
                  <THead>
                    <Tr>
                      <Th>Person</Th>
                      <Th numeric>Open</Th>
                      <Th numeric>Waiting 1h+</Th>
                      <Th numeric>Replies</Th>
                      <Th numeric className="fx-col-optional">
                        Notes
                      </Th>
                      <Th numeric className="fx-col-optional">
                        Resolved
                      </Th>
                      <Th className="fx-col-secondary">Last {windowDays} days</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {rows.map((person) => {
                      const me = person.id === meId;
                      const queue = `/inbox?assigned=${me ? "me" : person.id}`;
                      return (
                        <Tr key={person.id}>
                          <Td>
                            {/* "You" is the library's own mark. It used to be an accent chip
                                beside the name, which canon §6 refuses: the accent is the
                                primary, the current page, links, focus and selection — never a
                                person and never "you". */}
                            <IdentCell
                              lead={<Avatar name={person.name} size="md" hue={hues.get(person.id)} />}
                              titleText={person.name}
                              title={
                                <>
                                  {person.name}
                                  {me && <span className="fx-person-you"> You</span>}
                                </>
                              }
                              sub={`${levelChip(person.role)} · ${ago(person.lastActiveAt, now)}`}
                            />
                          </Td>
                          <Td numeric>
                            {person.open ? (
                              <Link className="people-open" href={`${queue}&status=unresolved`}>
                                {person.open}
                              </Link>
                            ) : (
                              <span className="people-zero">0</span>
                            )}
                          </Td>
                          {/* Late is the cell's own mark, not a wash across the row
                              (canon §7.5): the ruby figure and its icon, in the cell
                              that is late. A zero still counts, so the stacked row on
                              a phone does not show a label with nothing beside it. */}
                          <Td numeric>
                            {person.waitingLong > 0 ? (
                              <Link className="people-open" href={`${queue}&waited=1h`}>
                                <Urgency tone="urgent">{person.waitingLong}</Urgency>
                              </Link>
                            ) : (
                              <span className="people-zero">0</span>
                            )}
                          </Td>
                          <Td numeric>{count(person.replies)}</Td>
                          <Td numeric className="fx-col-optional">
                            {count(person.notes)}
                          </Td>
                          <Td numeric className="fx-col-optional">
                            {count(person.resolved)}
                          </Td>
                          <Td className="fx-col-secondary people-spark">
                            <Sparkline
                              label={`${person.name}'s replies per day, last ${windowDays} days`}
                              values={person.daily}
                              width={104}
                              height={22}
                              today
                            />
                          </Td>
                        </Tr>
                      );
                    })}
                  </TBody>
                </Table>
              )}
            </>
          )}
        </div>
      </div>
    </AppShell>
  );
}
