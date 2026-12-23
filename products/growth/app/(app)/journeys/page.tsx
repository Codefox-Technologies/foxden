import type { Metadata } from "next";
import NextLink from "next/link";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { buttonClass } from "@/packages/brand/react/controls";
import {
  LinkSentence,
  type LinkSentencePart,
} from "@/packages/brand/react/LinkSentence";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { Pagination } from "@/packages/brand/react/Navigation";
import {
  IdentCell,
  Table,
  TableEmpty,
  TBody,
  Td,
  Th,
  THead,
  Tr,
} from "@/packages/brand/react/Table";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { ListFilters } from "@/app/(app)/campaigns/ListFilters";
import { TriggerMark, triggerShort } from "@/components/journeys/TriggerMark";
import { StateMark, type GrowthState } from "@/components/moments/StateMark";
import { StarterCards } from "@/components/journeys/StarterCards";
import { count, figure } from "@/lib/audience/words";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import type { JourneyState } from "@/lib/db/schema";
import { listJourneys } from "@/lib/journeys/list";
import { journeyTally } from "@/lib/journeys/tally";
import { namesFor } from "@/lib/journeys/journeys";
import {
  JOURNEY_COPY,
  STATE_COPY,
  stateChip,
  triggerWords,
} from "@/lib/journeys/words";
import { waitingForPeople } from "@/lib/outward/registry";
import { waitingWords, waitsWords } from "@/lib/outward/words";
import { WaitingForYou } from "@/components/outward/WaitingForYou";
import { waitingLooks } from "@/lib/home/brief";
import { PageHead } from "@/components/shell/PageHead";
import { NewJourney } from "./NewJourney";

export const metadata: Metadata = { title: "Journeys" };
export const dynamic = "force-dynamic";

const PAGE = 50;
const STATES: JourneyState[] = ["draft", "live", "paused", "archived"];

export default async function JourneysPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePageUser();
  const decide = user.kind !== "agent" && canManage(user);
  const query = await searchParams;
  const state = textParam(query.state);
  const chosen =
    state && (STATES as string[]).includes(state)
      ? (state as JourneyState)
      : null;
  const cursor = textParam(query.cursor) ?? null;
  const before = textParam(query.before) ?? null;
  const at = Math.max(0, Number(textParam(query.at) ?? 0) || 0);
  const db = getDb();
  const [page, waiting, tally] = await Promise.all([
    listJourneys(db, { state: chosen, cursor, before, limit: PAGE }),
    cursor || before
      ? Promise.resolve([])
      : waitingForPeople(db, user, "journey"),
    journeyTally(db),
  ]);
  const looks = await waitingLooks(db, waiting);
  const sentence: LinkSentencePart[] = [];
  if (tally.live)
    sentence.push({
      href: "/journeys?state=live",
      count: tally.live,
      words: tally.live === 1 ? "journey runs" : "journeys run",
    });
  if (tally.inNow)
    sentence.push(
      `${sentence.length ? " with " : ""}${figure(tally.inNow)} ${tally.inNow === 1 ? "person in it now" : "people in them now"}`,
    );
  if (waiting.length)
    sentence.push(...(sentence.length ? [", "] : []), {
      href: "#waiting",
      count: waiting.length,
      words: waitsWords(waiting.length, decide),
    });
  if (tally.drafts)
    sentence.push(...(sentence.length ? [", and "] : []), {
      href: "/journeys?state=draft",
      count: tally.drafts,
      words: tally.drafts === 1 ? "draft" : "drafts",
    });
  if (sentence.length) sentence.push(".");
  const any =
    page.rows.length > 0 ||
    chosen !== null ||
    cursor !== null ||
    before !== null;
  // Archived journeys stay out of the list until the filter asks for them.
  const shownRows = chosen
    ? page.rows
    : page.rows.filter((r) => r.journey.state !== "archived");
  const rows = await Promise.all(
    shownRows.map(async (r) => {
      if (!r.definition) return { ...r, trigger: null };
      const names = await namesFor(db, r.definition);
      return {
        ...r,
        trigger: {
          short: triggerShort(r.definition.trigger, names),
          long: triggerWords(r.definition.trigger, names),
        },
      };
    }),
  );
  const newJourney = (
    <NextLink
      className={buttonClass({ variant: "primary" })}
      href="/journeys?new=1"
    >
      <Icon name="plus" /> New journey
    </NextLink>
  );

  return (
    <>
      <PageHead
        title="Journeys"
        description={
          sentence.length ? (
            <LinkSentence
              as="span"
              className="growth-tallies"
              parts={sentence}
            />
          ) : (
            JOURNEY_COPY.listIntro
          )
        }
        actions={any ? newJourney : undefined}
      />
      <div className="growth-body">
        <WaitingForYou items={waiting} looks={looks} />
        {!any ? (
          <div className="growth-stack">
            <EmptyState
              headingLevel={2}
              title={JOURNEY_COPY.emptyTitle}
              hint={JOURNEY_COPY.emptyHint}
            />
            <StarterCards />
          </div>
        ) : (
          <Table
            caption="Journeys"
            className="growth-jn-list"
            stack="line"
            layout="fixed"
            toolbar={
              <ToolbarBand label="Which journeys">
                <ListFilters
                  facets={[
                    {
                      name: "state",
                      label: "State",
                      options: STATES.map((s) => ({
                        value: s,
                        label: STATE_COPY[s].label,
                      })),
                    },
                  ]}
                  values={{ state: chosen ?? "" }}
                  matching={
                    chosen
                      ? count(rows.length + at, "journey", "journeys") + (page.next ? " and more" : "")
                      : undefined
                  }
                />
              </ToolbarBand>
            }
          >
            <THead>
              <Tr>
                <Th>Journey</Th>
                <Th width={190}>State</Th>
                <Th width={96} numeric>
                  In it now
                </Th>
                <Th width={110} numeric>
                  Entered, 30d
                </Th>
                <Th width={96} numeric data-roomy="">
                  Sent, 30d
                </Th>
                <Th width={110} numeric data-roomy="">
                  Clicked
                </Th>
              </Tr>
            </THead>
            <TBody>
              {rows.length === 0 ? (
                <TableEmpty
                  columns={6}
                  filtered
                  title="No journeys in that state"
                  hint="Choose another state, or see them all."
                  action={<NextLink className={buttonClass({ variant: "secondary" })} href="/journeys">Clear the filter</NextLink>}
                />
              ) : (
                rows.map((r) => {
                  const chip = stateChip({
                    state: r.journey.state,
                    pauseReason: r.journey.pauseReason,
                    waiting: r.waiting !== null,
                  });
                  const f = r.figures;
                  const paused = chip.label.startsWith("Paused: ");
                  // A journey that never started has no figures: one quiet line, never four zeros.
                  const unstarted = !r.journey.startedAt;
                  const goal =
                    f.goal && r.journey.startedAt && f.goal.of
                      ? `Goal: ${figure(f.goal.reached)} of ${figure(f.goal.of)}`
                      : null;
                  return (
                    <Tr key={r.journey.id} href={`/journeys/${r.journey.id}`}>
                      <Td>
                        <IdentCell
                          lead={
                            <TriggerMark
                              trigger={r.definition?.trigger ?? null}
                            />
                          }
                          title={
                            <Link asChild>
                              <NextLink href={`/journeys/${r.journey.id}`}>
                                {r.journey.name}
                              </NextLink>
                            </Link>
                          }
                          titleText={r.journey.name}
                          sub={
                            <span title={r.trigger?.long}>
                              {r.trigger?.short ?? "No trigger yet"}
                            </span>
                          }
                        />
                      </Td>
                      <Td label="State" end>
                        <span className="growth-jn-state">
                          <StateMark
                            state={markOf(r.journey.state, r.waiting !== null)}
                            label={
                              paused
                                ? "Paused"
                                : r.waiting !== null &&
                                    r.journey.state !== "archived"
                                  ? waitingWords(decide)
                                  : chip.label
                            }
                          />
                          {paused ? (
                            <span className="growth-jn-state-sub">
                              {chip.label.slice("Paused: ".length)}
                            </span>
                          ) : null}
                          {f.held > 0 ? (
                            <span className="growth-jn-state-sub">
                              <Link asChild>
                                <NextLink
                                  href={`/journeys/${r.journey.id}?people=held`}
                                >
                                  {f.held === 1
                                    ? "1 waits to enter"
                                    : `${figure(f.held)} wait to enter`}
                                </NextLink>
                              </Link>
                            </span>
                          ) : goal ? (
                            <span className="growth-jn-state-sub">{goal}</span>
                          ) : null}
                        </span>
                      </Td>
                      {unstarted ? (
                        <>
                          <Td
                            colSpan={2}
                            align="end"
                            className="growth-muted"
                            data-wide=""
                          >
                            Not started
                          </Td>
                          <Td colSpan={2} data-wide="" data-roomy="" />
                        </>
                      ) : (
                        <>
                          <Td label="In it now" numeric data-in-now="">
                            {f.inNow ? (
                              <Link asChild>
                                <NextLink
                                  href={`/journeys/${r.journey.id}?people=in_it`}
                                >
                                  {figure(f.inNow)}
                                </NextLink>
                              </Link>
                            ) : (
                              <span className="growth-muted">{figure(0)}</span>
                            )}
                          </Td>
                          <Td label="Entered, 30 days" numeric data-wide="">
                            {figure(f.entered30d)}
                          </Td>
                          <Td
                            label="Sent, 30 days"
                            numeric
                            data-wide=""
                            data-roomy=""
                          >
                            {figure(f.sent30d)}
                          </Td>
                          <Td
                            label="Clicked"
                            numeric
                            data-wide=""
                            data-roomy=""
                          >
                            {f.sent30d ? (
                              <>
                                {figure(f.clicked30d)}{" "}
                                <span className="growth-muted">
                                  ({wholePercent(f.clicked30d, f.sent30d)})
                                </span>
                              </>
                            ) : (
                              <span className="growth-muted">{figure(0)}</span>
                            )}
                          </Td>
                        </>
                      )}
                    </Tr>
                  );
                })
              )}
            </TBody>
          </Table>
        )}
        {page.next || page.prev ? (
          <Pagination
            from={rows.length ? at + 1 : 0}
            to={at + rows.length}
            prevHref={
              page.prev
                ? hrefWith("/journeys", {
                    state: chosen ?? undefined,
                    before: page.prev,
                    at: Math.max(0, at - PAGE) || undefined,
                  })
                : null
            }
            nextHref={
              page.next
                ? hrefWith("/journeys", {
                    state: chosen ?? undefined,
                    cursor: page.next,
                    at: at + rows.length,
                  })
                : null
            }
          />
        ) : null}
      </div>
      {textParam(query.new) || textParam(query.starter) ? (
        <NewJourney
          asked={textParam(query.starter) ?? ""}
          plan={textParam(query.plan) || null}
          closeHref="/journeys"
        />
      ) : null}
    </>
  );
}

/** "11%": a share as a whole percentage, so every row reads the same way. */
const wholePercent = (n: number, of: number) =>
  `${Math.round((n / of) * 100)}%`;

function markOf(state: JourneyState, waiting: boolean): GrowthState {
  if (waiting && state !== "archived") return "waiting";
  return state === "live"
    ? "live"
    : state === "paused"
      ? "paused"
      : state === "archived"
        ? "archived"
        : "draft";
}
