"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { clockTime, formatDuration, formatRelativeTime, shortDate } from "@codefox/shared/format";
import { ApiError, errorMessage } from "@/lib/client/api";
import { usePoll } from "@/lib/client/poll";
import type {
  CulpeoOverview,
  OverviewPeriod,
  OverviewQueue,
  StaffWorkspace,
} from "@/lib/client/types";
import { Avatar } from "@/packages/brand/react/Avatar";
import { BarChart, HBars } from "@/packages/brand/react/Charts";
import { ChartFrame } from "@/packages/brand/react/ChartFrame";
import { Card, CardBody, CardFooter, CardHeader } from "@/packages/brand/react/controls";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { Figure, Tiles } from "@/packages/brand/react/Figures";
import { FilterPicker, Segmented } from "@/packages/brand/react/Filter";
import { HeadBand, KeyFacts, ScopeLine } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { List, ListItem } from "@/packages/brand/react/List";
import { personHueMap } from "@/packages/brand/react/person-hues";
import { Loading, SkeletonCard, SkeletonTiles } from "@/packages/brand/react/Skeleton";
import { readChoice, writeChoice } from "@/packages/brand/react/storage";
import { AppShell } from "../AppShell";
import { ErrorNotice } from "../ErrorNotice";
import { WorkspaceGate } from "../WorkspaceGate";
import { REPLY_BREACH_MS, REPLY_LINE_MS } from "../reply-clock";
import { CHANNEL_NAMES, channelShares, PERIOD_HINT, PERIODS, spanWords, waitTone } from "./overview-view";
import "./overview.css";

/* The operator's first screen: the queue as it stands, then one chart, then
   the breakdowns — the order Intercom's live dashboard, Zendesk Explore's
   default and Front's analytics all put them in, because it is the order the
   questions arrive in. What needs somebody now, is the team keeping up, and
   only then where the work came from and who took it.

   Every surface is the den library's (packages/brand/react): the overview
   composition is `HeadBand` + `PageHeader` + `ScopeLine` + `Tiles` (canon §4.4
   and §4.5), the fortnight and the channel mix are `Charts`, the teammates a
   `List` and the agent's own work `KeyFacts`. What this file adds is the data
   and the layout around them. */

const PERIOD_KEY = "communications:overview-period";

/** A median or a wait, as words; the words "None in this period" where there is nothing to average. */
const duration = (seconds: number | null) => (seconds === null ? "None in this period" : formatDuration(seconds, { minutes: true }));

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * The head's sentence, in the figures the band beside it shows (canon §10). It
 * says "of them" rather than "and", because an unassigned conversation is
 * often also one nobody has answered: the two tiles overlap, and a sentence
 * that added them would be arithmetic the page cannot back up.
 */
function headSentence(queue: OverviewQueue): string {
  if (queue.open === 0) return "Nothing is open: every conversation these inboxes hold has been resolved.";
  const open = plural(queue.open, "conversation", "conversations");
  const facts = [
    queue.unassigned > 0 ? `${queue.unassigned} of them with nobody holding ${queue.unassigned === 1 ? "it" : "them"}` : null,
    queue.awaitingFirstReply > 0 ? `${queue.awaitingFirstReply} with nothing said back yet` : null,
  ].filter(Boolean);
  return facts.length ? `${open} open right now, ${facts.join(" and ")}.` : `${open} open right now, every one of them owned and answered.`;
}

/** `waitTone`'s four words as the canon's three figure tones (§7.2). */
const FIGURE_TONE = { good: "plain", neutral: "plain", warn: "attention", bad: "urgent" } as const;

export function OverviewWorkspace() {
  return <WorkspaceGate>{(workspace) => <OverviewSession workspace={workspace} />}</WorkspaceGate>;
}

function OverviewSession({ workspace }: { workspace: StaffWorkspace }) {
  const router = useRouter();
  const [refresh, setRefresh] = useState(0);
  const [period, setPeriod] = useState<OverviewPeriod>("7d");
  const [inboxId, setInboxId] = useState("");
  useEffect(() => {
    const held = readChoice(PERIOD_KEY, PERIODS.map(([value]) => value));
    if (held) setPeriod(held);
  }, []);
  const choosePeriod = (next: OverviewPeriod) => {
    setPeriod(next);
    writeChoice(PERIOD_KEY, next);
  };

  const query = new URLSearchParams({ period, ...(inboxId ? { inboxId } : {}) });
  // Aggregates over a month of conversations: the inbox's 2s list poll would be
  // a dozen scans a minute for numbers that move in minutes.
  const poll = usePoll<CulpeoOverview>(`/overview?${query}`, refresh, {}, 30_000);
  /* `usePoll` is keyed on the path, so changing the period or the inbox empties
     its data until the next answer lands — the whole board would blink back to
     a skeleton on every press of a filter. The last payload is held and shown
     dimmed instead, which is also how the screen says a figure is one press
     out of date rather than wrong. */
  const [held, setHeld] = useState<CulpeoOverview>();
  useEffect(() => {
    if (poll.data) setHeld(poll.data);
  }, [poll.data]);
  const data = poll.data ?? held;
  const stale = !poll.data && !!held;

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (poll.error instanceof ApiError && poll.error.status === 401) router.replace("/login");
  }, [poll.error, router]);

  // The inbox filter travels into every link out of here: a tile that said
  // "Sales, 4 unassigned" and then opened every inbox's queue would be lying
  // about what was counted.
  const inboxQuery = inboxId ? `&inbox=${encodeURIComponent(inboxId)}` : "";
  const since = data ? PERIOD_HINT[data.period] : PERIOD_HINT[period];
  const scope = workspace.inboxes.find((inbox) => inbox.id === inboxId)?.name ?? "Every inbox you can see";

  // A hue is the person's and is the same in every den product; on this
  // surface no two people share one (canon §5.10, §7.9).
  const hues = useMemo(
    () => personHueMap((data?.people ?? []).map((person) => ({ id: person.id }))),
    [data?.people],
  );

  const queue = data?.queue;
  const oldestTone = queue ? FIGURE_TONE[waitTone(queue.oldestWaitingSince, now)] : "plain";

  return (
    <AppShell workspace={workspace}>
      <div className="page-scroll">
        <HeadBand>
          <PageHeader
            title="Overview"
            description={queue ? headSentence(queue) : "What the queue looks like right now, and how the team and the agent have been keeping up."}
            actions={
              <>
                <Segmented
                  label="Period"
                  className="ov-period"
                  value={period}
                  onValueChange={(next) => choosePeriod(next as OverviewPeriod)}
                  options={PERIODS.map(([value, label]) => ({ value, label }))}
                />
                {workspace.inboxes.length > 1 && (
                  <FilterPicker
                    label="Inbox"
                    value={inboxId}
                    onValueChange={setInboxId}
                    options={workspace.inboxes.map((inbox) => ({ value: inbox.id, label: inbox.name }))}
                  />
                )}
              </>
            }
          />
          <ScopeLine icon={<Icon name="inbox" />} scope={scope}>
            {`, every conversation open now · live, updated ${clockTime(now)} · everything below it counts ${since} · a reply is late past ${spanWords(REPLY_LINE_MS)} of the visitor's message and a breach past ${spanWords(REPLY_BREACH_MS)}`}
          </ScopeLine>

          {/* `Tiles` takes no native props, so the dimming the board gets from
              `data-stale` arrives here as a class. */}
          {queue && data!.total > 0 && (
            <Tiles label="The queue right now" className={stale ? "ov-stale" : undefined}>
              {/* The lead: every other figure on the page is a slice of it. */}
              <Figure
                lead
                icon={<Icon name="inbox" />}
                name="Open"
                value={queue.open}
                unit="not resolved"
                href={`/inbox?status=unresolved${inboxQuery}`}
                detail="Everything still open, whoever is holding it"
                foot={queue.withAgent ? `${plural(queue.withAgent, "conversation is", "conversations are")} with the agent` : "None of them with the agent"}
              />
              <Figure
                name="Unassigned"
                value={queue.unassigned}
                unit={queue.unassigned === 1 ? "conversation" : "conversations"}
                tone={queue.unassigned ? "attention" : "plain"}
                href={`/inbox?assigned=unassigned&status=unresolved&handled=people${inboxQuery}`}
                detail={queue.unassigned ? "Nobody is holding these" : "Everything has an owner"}
              />
              <Figure
                name="Awaiting first reply"
                value={queue.awaitingFirstReply}
                unit={queue.awaitingFirstReply === 1 ? "conversation" : "conversations"}
                tone={queue.awaitingFirstReply ? "attention" : "plain"}
                href={`/inbox?status=unresolved&sort=waiting${inboxQuery}`}
                detail={queue.awaitingFirstReply ? "Nothing said back yet" : "Everyone has had an answer"}
              />
              {/* The one tile with nowhere to go: the inbox can filter on
                  "waited over an hour" but not on "the single oldest", so a
                  link here would open a list this number is not the top of. */}
              <Figure
                name="Oldest wait"
                icon={<Icon name="hourglass" />}
                value={queue.oldestWaitingSince ? duration((now - Date.parse(queue.oldestWaitingSince)) / 1000) : "None"}
                tone={oldestTone}
                detail={
                  queue.oldestWaitingSince
                    ? `Since ${formatRelativeTime(queue.oldestWaitingSince, { now, style: "narrow" })}`
                    : "Nobody is waiting"
                }
              />
            </Tiles>
          )}
        </HeadBand>

        <div className="page">
          {!!poll.error && !data && (
            <ErrorNotice retryLabel="Reload overview" onRetry={() => setRefresh((count) => count + 1)}>
              {errorMessage(poll.error)}
            </ErrorNotice>
          )}

          {!data && !poll.error && (
            // The shape the route's own fallback drew, so the wait does not
            // change shape halfway through it (WorkspaceSkeleton, shape="tiles").
            <Loading label="Loading overview">
              <SkeletonTiles count={4} />
              <SkeletonCard lines={6} />
            </Loading>
          )}

          {data && data.total === 0 && (
            <EmptyState
              title="No conversations yet"
              action={
                <Link className="fx-btn fx-btn-primary" href="/channels">
                  Open Channels
                </Link>
              }
            >
              <p>
                Every figure on this board is counted from conversations in the inboxes you can
                see, and there are none yet. Share a channel’s address, or embed the widget, and the
                queue, the speeds and the agent’s own work appear here as they happen.
              </p>
            </EmptyState>
          )}

          {data && data.total > 0 && (
            <div className="ov-board" data-stale={stale || undefined} aria-busy={stale}>
              <Card>
                <CardHeader title="Opened and resolved" subtitle={`Per day, last ${data.trend.length} days · ${data.total - data.queue.open} of ${data.total} conversations are resolved in all`} />
                <CardBody className="ov-trend-body">
                  <KeyFacts
                    columns={4}
                    items={[
                      { label: `Opened, ${since}`, value: data.throughput.opened, figure: true },
                      { label: `Resolved, ${since}`, value: data.throughput.resolved, figure: true },
                      { label: `First reply, median, ${since}`, value: duration(data.throughput.medianFirstReplySeconds), figure: true },
                      { label: `Resolution, median, ${since}`, value: duration(data.throughput.medianResolutionSeconds), figure: true },
                    ]}
                  />
                  <ChartFrame height={240}>
                    {(width) => (
                      <BarChart
                        label={`Conversations opened and resolved per day, last ${data.trend.length} days`}
                        width={width}
                        height={240}
                        integer
                        categories={data.trend.map((day) => shortDate(day.day, { timeZone: "UTC" }))}
                        series={[
                          { label: "Opened", values: data.trend.map((day) => day.opened) },
                          { label: "Resolved", values: data.trend.map((day) => day.resolved) },
                        ]}
                      />
                    )}
                  </ChartFrame>
                </CardBody>
              </Card>

              <div className="ov-breakdowns">
                <Card className="ov-card">
                  <CardHeader title="Where it arrives from" subtitle={`Conversations opened, ${since}`} />
                  <Channels channels={data.channels} />
                  {/* Slack is not an arrival channel — nobody writes in from a
                      thread as a customer — so it sits under the mix as what it
                      is: where the answer was typed (lib/slack/relay.ts). */}
                  <CardFooter>
                    <Icon name="message-square-reply" size={14} />
                    {data.slackReplies === 1 ? "1 reply written in Slack" : `${data.slackReplies} replies written in Slack`}
                  </CardFooter>
                </Card>

                <Card className="ov-card">
                  <CardHeader
                    title="Who is carrying it"
                    subtitle={`Busiest first, resolved ${since}`}
                    actions={
                      <Link className="fx-btn fx-btn-sm" href="/people">
                        All people
                      </Link>
                    }
                  />
                  {data.people.length === 0 ? (
                    <CardBody>
                      <EmptyState
                        bare
                        filtered
                        headingLevel={3}
                        title="Nobody is holding anything"
                        hint="No teammate has an open conversation or resolved one in this period."
                      />
                    </CardBody>
                  ) : (
                    <List label="Teammates by what they are holding">
                      {data.people.map((person) => (
                        <ListItem
                          key={person.id}
                          title={person.name}
                          lead={<Avatar name={person.name} size="sm" hue={hues.get(person.id)} />}
                          sub={plural(person.open, "open", "open")}
                          trail={plural(person.resolved, "resolved", "resolved")}
                        />
                      ))}
                    </List>
                  )}
                </Card>

                <Card className="ov-card">
                  <CardHeader title="The agent" subtitle={`Its own work, ${since}`} />
                  <CardBody>
                    {data.agent.draftsProposed || data.agent.autoReplies || data.agent.handoffs ? (
                      <KeyFacts
                        columns={3}
                        items={[
                          { label: "Drafts proposed", value: data.agent.draftsProposed, figure: true, sub: `${data.agent.draftsSent} sent as written` },
                          { label: "Auto replies", value: data.agent.autoReplies, figure: true, sub: "Sent without review" },
                          { label: "Handed to people", value: data.agent.handoffs, figure: true, sub: "It would not answer" },
                        ]}
                      />
                    ) : (
                      <EmptyState
                        bare
                        filtered
                        headingLevel={3}
                        title="Nothing from the agent"
                        hint={`It was not asked for a draft and sent nothing on its own ${since}.`}
                      />
                    )}
                  </CardBody>
                </Card>
              </div>
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}

function Channels({ channels }: { channels: CulpeoOverview["channels"] }) {
  const shares = channelShares(channels);
  if (shares.length === 0) {
    return (
      <CardBody>
        <EmptyState
          bare
          filtered
          headingLevel={3}
          title="Nothing arrived"
          hint="No conversation started in this period."
        />
      </CardBody>
    );
  }
  const total = shares.reduce((sum, channel) => sum + channel.conversations, 0);
  return (
    <CardBody>
      <ChartFrame height={shares.length * 40}>
        {(width) => (
          <HBars
            label="Conversations by the channel they arrived through"
            width={width}
            total={total}
            rows={shares.map((channel) => ({
              label: `${CHANNEL_NAMES[channel.channel] ?? channel.channel} · ${channel.share}%`,
              value: channel.conversations,
            }))}
          />
        )}
      </ChartFrame>
    </CardBody>
  );
}
