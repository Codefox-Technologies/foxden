import type { Metadata } from "next";
import NextLink from "next/link";
import { redirect } from "next/navigation";
import { sql } from "drizzle-orm";
import { textParam } from "@codefox/shared/list/params.ts";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { LogoTile } from "@/packages/brand/react/Marks";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { VisuallyHidden } from "@/packages/brand/react/Spinner";
import { StoryCard } from "@/packages/brand/react/StoryCard";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import { WeeksChart } from "@/components/results/Charts";
import { addCostAction, countCostWithAdsAction, removeCostAction } from "@/components/results/revenue/actions";
import { AddCost, CountWithAds, RemoveCost } from "@/components/results/revenue/CostForms";
import { InLink } from "@/components/results/revenue/InLink";
import { RevenuePeriodPicker } from "@/components/results/revenue/PeriodPicker";
import { TouchPath } from "@/components/results/TouchPath";
import { WhatTheyTold } from "@/components/results/WhatTheyTold";
import { PhotoThumb } from "@/components/review/Thumbs";
import { MoreAbout } from "@/components/shell/MoreAbout";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { audienceSummary } from "@/lib/audience/summary";
import { figure } from "@/lib/audience/words";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { audienceByWeek, campaignsSideBySide } from "@/lib/campaigns/overview";
import { outcomesWhere } from "@/lib/campaigns/results";
import { getDb, type DbOrTx } from "@/lib/db/client";
import type { User } from "@/lib/auth/session";
import { postFiguresSince } from "@/lib/results/social";
import { listCampaignNames } from "@/lib/revenue/campaign-names";
import { loadChannels } from "@/lib/revenue/channels";
import { costDays, costDaysWhy, listCosts, thingNames } from "@/lib/revenue/costs";
import { MODELS, type Model } from "@/lib/revenue/credit";
import { moneyList, moneyWords } from "@/lib/revenue/money";
import { listWonDeals, mayReadRevenue, PERIOD_NAMES, PERIODS, periodSpan, revenueCredit, revenueNotYet, revenueOverview, thingHref, type Period, type RevenueScope } from "@/lib/revenue/revenue";
import { howTheyHeard } from "@/lib/revenue/told";
import { COSTS_COPY, MODEL_NAMES, MODEL_WORDS, REVENUE_COPY, REVENUE_HONESTY, TOLD_COPY } from "@/lib/revenue/words";
import { dayWords, daySpanWords, monthWords } from "@/lib/time/words";
import { TRACKING_COPY } from "@/lib/tracking/words";
import "@/components/review/review.css";
import "@/components/results/results.css";
import "@/components/results/revenue/revenue.css";

export const metadata: Metadata = { title: "Results" };
export const dynamic = "force-dynamic";

const n = (v: number) => v.toLocaleString("en-GB");
const part = (v: number) => v.toLocaleString("en-GB", { maximumFractionDigits: 1 });
const DEALS_A_PAGE = 10;

/** Deals and what led to them are drawn only for a person who may see revenue. */
export default async function ResultsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const query = await searchParams;
  const campaign = textParam(query.campaign);
  if (campaign) redirect(`/campaigns/${encodeURIComponent(campaign)}`);
  const db = getDb();
  const asked = textParam(query.period);
  const period = PERIODS.includes(asked as Period) ? (asked as Period) : "this_quarter";
  const modelAsked = textParam(query.model);
  const model = MODELS.includes(modelAsked as Model) ? (modelAsked as Model) : null;
  const month = textParam(query.month) ?? null;
  const scope: RevenueScope = { period, model, month };
  const [revenue, notYet] = await Promise.all([mayReadRevenue(db, user), revenueNotYet(db)]);
  const offset = Math.max(0, Number(textParam(query.offset)) || 0);
  return (
    <>
      <PageHead
        title="Results"
        actions={
          <span className="growth-rv-head-actions">
            <RevenuePeriodPicker base={model ? `/results?model=${model}` : "/results"} value={period} options={PERIODS.map((p) => ({ value: p, label: PERIOD_NAMES[p] }))} />
          </span>
        }
      />
      <PageBody>
        <div className="growth-rv-page">
          {revenue ? await Revenue({ db, user, scope, offset, notYet }) : null}
          {await Sends({ db, scope })}
        </div>
      </PageBody>
    </>
  );
}

async function Revenue({ db, user, scope, offset, notYet }: { db: DbOrTx; user: User; scope: RevenueScope; offset: number; notYet: boolean }) {
  const manager = canManage(user) && user.kind !== "agent";
  const [r, byChannel, byContent, names, set, heard, deals, allCosts] = await Promise.all([
    revenueOverview(db, scope),
    revenueCredit(db, { ...scope, by: "channel" }),
    revenueCredit(db, { ...scope, by: "content" }),
    listCampaignNames(db),
    loadChannels(db),
    howTheyHeard(db, user, scope),
    listWonDeals(db, { ...scope, offset, limit: DEALS_A_PAGE }),
    listCosts(db, { source: "manual" }),
  ]);
  const at = (o: { model?: Model; offset?: number }) => `/results?period=${scope.period}&model=${o.model ?? r.model}${scope.month ? `&month=${scope.month}` : ""}${o.offset ? `&offset=${o.offset}` : ""}`;
  const leadCurrency = (r.touched[0] ?? r.won[0])?.currency ?? "USD";
  const topChannel = byChannel.rows.find((c) => c.credited.some((m) => m.currency === leadCurrency && m.minor > 0)) ?? null;
  const pieces = byContent.rows.filter((x) => x.thing && x.credited.length).slice(0, 8);
  // Ad spend read from the platforms counts by itself, beside what people recorded.
  const spentFrom = COSTS_COPY.spentFrom(r.spentFromAds.length > 0, r.spent.some((m) => m.minor > (r.spentFromAds.find((a) => a.currency === m.currency)?.minor ?? 0)));
  // Each says what is not counted because ad spend covers its days.
  const [firstDay, lastDay] = [r.period.from.toISOString().slice(0, 10), new Date(r.period.to.getTime() - 1).toISOString().slice(0, 10)];
  const costs = allCosts.filter((c) => c.fromDay <= lastDay && c.toDay >= firstDay);
  const [days, things] = await Promise.all([costDays(db, costs), thingNames(db, costs.flatMap((c) => (c.objectKind && c.objectId ? [{ kind: c.objectKind, id: c.objectId }] : [])))]);
  const channelName = new Map(set.channels.map((c) => [c.id, c.name]));
  const campaignName = new Map(names.map((x) => [x.slug, x.label]));
  const costFor = (c: (typeof costs)[number]) => (c.campaignSlug ? (campaignName.get(c.campaignSlug) ?? c.campaignSlug) : c.objectKind ? (things.get(`${c.objectKind}:${c.objectId}`) ?? COSTS_COPY.goneThing(c.objectKind)) : null);
  const add = manager ? (
    <AddCost
      action={addCostAction}
      channels={set.channels}
      currencies={[...new Set([leadCurrency, ...costs.map((c) => c.currency), "USD", "EUR", "GBP", "ZAR"])]}
      campaigns={names.map((x) => ({ slug: x.slug, label: x.label }))}
      thisMonth={new Date().toISOString().slice(0, 7)}
    />
  ) : null;
  return (
    <>
      {notYet ? null : r.wonDeals === 0 ? (
        <EmptyState title="No won deals" hint={REVENUE_COPY.noWon(r.period.name)} />
      ) : (
        <StoryCard
          kicker={r.period.name}
          headline={`Marketing touched ${n(r.touchedDeals)} of the ${n(r.wonDeals)} ${r.wonDeals === 1 ? "deal" : "deals"} won${topChannel ? `, and ${topChannel.name} took the most credit` : ""}.`}
          people={{ clicked: r.kinds.brought, opened: r.kinds.helped, notYet: r.kinds.none }}
          keyLabels={{ clicked: REVENUE_COPY.kinds.brought, opened: REVENUE_COPY.kinds.helped, notYet: REVENUE_COPY.kinds.none }}
          peopleLabel={`${r.kinds.brought} brought, ${r.kinds.helped} helped, ${r.kinds.none} with no touch recorded`}
          chips={[
            ...(r.touched.length ? [{ value: moneyList(r.touched), label: <>touched by marketing, of {moneyList(r.won)} won</> }] : [{ value: moneyList(r.won), label: "won" }]),
            ...(r.spent.length ? [{ value: moneyList(r.spent), label: `spent, ${spentFrom.charAt(0).toLowerCase()}${spentFrom.slice(1)}` }] : []),
            ...(r.costPerNewCustomer.length ? [{ value: moneyWords(r.costPerNewCustomer[0]!), label: r.costPerNewCustomer[0]!.newCustomers === 1 ? "for the one new customer marketing touched" : `for each of the ${n(r.costPerNewCustomer[0]!.newCustomers)} new customers marketing touched` }] : []),
            ...(r.daysToWon === null ? [] : [{ value: n(r.daysToWon), label: "days, first touch to won" }]),
            ...(r.noValue ? [{ value: n(r.noValue), label: r.noValue === 1 ? "deal has no value in Customers" : "deals have no value in Customers" }] : []),
          ]}
          steps={[
            { value: n(r.path.visits), label: REVENUE_COPY.pathVisits },
            { value: n(r.path.signups), label: "sign-ups" },
            { value: n(r.path.dealsOpened), label: "deals opened" },
            { value: n(r.path.won), label: "won" },
          ]}
        />
      )}
      {byChannel.rows.length || costs.length || add ? (
        <section aria-labelledby="results-channels">
          <SectionHead
            id="results-channels"
            title={notYet ? "Spent by channel" : "By channel"}
            aside={notYet ? (r.spent.length ? `${moneyList(r.spent)}. ${spentFrom}.` : undefined) : MODEL_WORDS[r.model]}
            actions={
              <span className="growth-rv-head-actions">
                {notYet ? null : <SegmentedLinks label="Credit" size="sm" value={r.model} href={(m) => at({ model: m as Model })} options={MODELS.map((m) => ({ value: m, label: MODEL_NAMES[m] }))} />}
                {add}
              </span>
            }
          />
          {notYet && byChannel.rows.length ? (
            <Table caption="What each channel cost" embedded stack="line">
              <THead>
                <Tr>
                  <Th>Channel</Th>
                  <Th numeric>Spent</Th>
                </Tr>
              </THead>
              <TBody>
                {byChannel.rows.map((c) => (
                  <Tr key={c.key}>
                    <Td>{c.name}</Td>
                    <Td label="Spent" numeric>{moneyList(c.spent)}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          ) : byChannel.rows.length ? (
            <Table caption="What each channel brought and cost" embedded stack="line">
              <THead>
                <Tr>
                  <Th>Channel</Th>
                  <Th numeric>Credit</Th>
                  <Th numeric>Deals</Th>
                  <Th numeric>New customers</Th>
                  <Th numeric>Spent</Th>
                  <Th numeric>Cost of a new customer</Th>
                  <Th numeric>Back per 1 spent</Th>
                </Tr>
              </THead>
              <TBody>
                {byChannel.rows.map((c) => (
                  <Tr key={c.key}>
                    <Td>{c.name}</Td>
                    <Td label="Credit" numeric end>{c.credited.length ? moneyList(c.credited) : null}</Td>
                    <Td label="Deals" numeric>{c.deals ? n(c.deals) : null}</Td>
                    <Td label="New customers" numeric>{c.newCustomers ? part(c.newCustomers) : c.spent.length ? "0" : null}</Td>
                    <Td label="Spent" numeric>{c.spent.length ? moneyList(c.spent) : null}</Td>
                    <Td label="Cost of a new customer" numeric>{c.costPerNewCustomer.length ? moneyList(c.costPerNewCustomer) : null}</Td>
                    <Td label="Back per 1 spent" numeric>
                      {c.backPerSpent.length
                        ? c.backPerSpent.map((b) => `${b.ratio.toLocaleString("en-GB", { maximumFractionDigits: 2 })} ${b.currency}`).join(", ")
                        : c.spent.length
                          ? c.spent.map((m) => `0 ${m.currency}`).join(", ")
                          : null}
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          ) : null}
          {costs.length ? (
            <MoreAbout title={`Costs you entered (${costs.length})`}>
              <Table caption="Costs entered by hand" embedded density="compact" stack="line">
                <THead>
                  <Tr>
                    <Th>What</Th>
                    <Th>Channel</Th>
                    <Th>When</Th>
                    <Th numeric>Amount</Th>
                    <Th>
                      <VisuallyHidden>Actions</VisuallyHidden>
                    </Th>
                  </Tr>
                </THead>
                <TBody>
                  {costs.map((c) => {
                    const what = costFor(c);
                    const why = costDaysWhy(c, days.get(c.id));
                    const amount = moneyWords({ minor: c.amountMinor, currency: c.currency });
                    return (
                      <Tr key={c.id}>
                        <Td>
                          <span className="growth-rv-deal-name">
                            <span>{c.note ?? what ?? channelName.get(c.channelId) ?? "A cost"}</span>
                            {c.note && what ? <span className="growth-muted">{what}</span> : null}
                            {why ? <span className="growth-muted">{why}</span> : null}
                          </span>
                        </Td>
                        <Td label="Channel">{channelName.get(c.channelId) ?? "An archived channel"}</Td>
                        <Td label="When" className="growth-rv-nowrap">{wholeMonth(c.fromDay, c.toDay) ? monthWords(c.fromDay) : daySpanWords(c.fromDay, c.toDay)}</Td>
                        <Td label="Amount" numeric>{amount}</Td>
                        <Td end>
                          {manager && why ? <CountWithAds label={c.countWithAds ? COSTS_COPY.stopCountingAsWell : COSTS_COPY.countAsWell} run={countCostWithAdsAction.bind(null, c.id, !c.countWithAds)} /> : null}
                          {manager ? <RemoveCost label={`the cost of ${amount}`} remove={removeCostAction.bind(null, c.id)} /> : null}
                        </Td>
                      </Tr>
                    );
                  })}
                </TBody>
              </Table>
            </MoreAbout>
          ) : null}
        </section>
      ) : null}
      {deals.deals.length ? (
        <section aria-labelledby="results-deals">
          <SectionHead id="results-deals" title="Won deals" count={r.wonDeals} aside="Each opens in Customers" />
          <Table caption={`Deals won, ${r.period.name.toLowerCase()}`} embedded stack="line">
            <THead>
              <Tr>
                <Th>Deal</Th>
                <Th>Won</Th>
                <Th numeric>Value</Th>
                <Th>The way it came</Th>
              </Tr>
            </THead>
            <TBody>
              {deals.deals.map((d) => (
                <Tr key={d.id}>
                  <Td>
                    <span className="growth-rv-deal">
                      <LogoTile name={d.companyName ?? d.title} size="sm" />
                      <span className="growth-rv-deal-name">
                        {d.url ? <Link href={d.url}>{d.title}</Link> : <span>{d.title}</span>}
                        {d.companyName && !d.title.startsWith(d.companyName) ? <span className="growth-muted">{d.companyName}</span> : null}
                      </span>
                    </span>
                  </Td>
                  <Td label="Won" className="growth-rv-nowrap"><LocalTime at={d.wonAt.toISOString()} format="date" tz={r.period.timeZone} /></Td>
                  <Td label="Value" numeric end>{d.value ? moneyWords(d.value) : <span className="growth-muted">No value</span>}</Td>
                  <Td>
                    {d.path.length ? (
                      <span className="growth-rv-way">
                        <TouchPath touches={d.path} model={r.model} max={8} credited={[r.model === "first" ? d.firstId : d.lastId].filter((x): x is number => x !== null)} />
                        {d.first && d.last ? <span className="growth-muted">{d.path.length === 1 ? d.first.channel : d.first.channel === d.last.channel ? `${d.first.channel} first and last` : `${d.first.channel} first, ${d.last.channel} last`}</span> : null}
                      </span>
                    ) : (
                      <span className="growth-muted growth-rv-way-none">{REVENUE_COPY.kinds.none}{d.leadSource ? `; lead source in Customers: ${d.leadSource}` : ""}</span>
                    )}
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
          {offset > 0 || deals.more ? (
            <span className="growth-results-actions">
              {offset > 0 ? <InLink href={at({ offset: Math.max(0, offset - DEALS_A_PAGE) })}>Newer deals</InLink> : null}
              {deals.more ? <InLink href={at({ offset: offset + DEALS_A_PAGE })}>Older deals</InLink> : null}
            </span>
          ) : null}
        </section>
      ) : null}
      {pieces.length ? (
        <section aria-labelledby="results-pieces">
          <SectionHead id="results-pieces" title="The pieces that brought customers" />
          <ul className="growth-rv-pieces">
            {pieces.map((x) => {
              const href = thingHref(x.thing!.kind, x.thing!.id);
              return (
                <li key={x.key}>
                  <span className="growth-rv-piece-mark" aria-hidden><Icon name={x.thing!.kind === "post" ? "megaphone" : x.thing!.kind === "campaign" || x.thing!.kind === "journey" ? "mail" : x.thing!.kind === "form" ? "clipboard-list" : "file-text"} size={16} /></span>
                  <span className="growth-rv-piece-name">{href ? <InLink href={href}>{x.name}</InLink> : x.name}</span>
                  <span className="growth-rv-piece-figure">
                    <b>{moneyList(x.credited)}</b> <span className="growth-muted">from {n(x.deals)} {x.deals === 1 ? "deal" : "deals"}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {heard ? <WhatTheyTold heard={heard} note={false} /> : null}
      {notYet ? null : (
        <MoreAbout title="How deals are credited">
          <p className="growth-results-muted">
            {REVENUE_HONESTY} {REVENUE_COPY.saw} {REVENUE_COPY.months(r.period.timeZone)}
            {heard ? ` ${TOLD_COPY.apart}` : ""}
          </p>
        </MoreAbout>
      )}
    </>
  );
}

const SENDS_SHOWN = 6;
const POSTS_SHOWN = 5;

async function Sends({ db, scope }: { db: DbOrTx; scope: RevenueScope }) {
  const now = new Date();
  const span = await periodSpan(db, scope);
  // At least five weeks so the chart has a shape, at most a year.
  const weeks = Math.min(53, Math.max(5, Math.ceil((now.getTime() - span.from.getTime()) / (7 * 86_400_000))));
  const [lines, audience, summary, posts] = await Promise.all([campaignsSideBySide(db, SENDS_SHOWN), audienceByWeek(db, now, weeks), audienceSummary(db), postFiguresSince(db, span.from, POSTS_SHOWN)]);
  const opened = new Map(await Promise.all(lines.map((l) => outcomesWhere(db, sql`campaign_id = ${l.campaignId}`).then((o) => [l.campaignId, o.opened] as const))));
  const lastFour = audience.added.slice(-4).reduce((a, b) => a + b, 0);
  return (
    <>
      <section className="growth-results-section" aria-labelledby="results-sends">
        <SectionHead id="results-sends" title="Latest sends" aside={lines.length ? <>Clicked, and opened at least, of delivered. <NextLink href="/campaigns">Every email</NextLink></> : undefined} />
        {lines.length ? (
          <>
            <ol className="growth-results-sends">
              {lines.map((l) => {
                const clicked = l.tracked ? (l.clicked.share ?? 0) : 0;
                const op = l.tracked ? (opened.get(l.campaignId)?.share ?? 0) : 0;
                return (
                  <li key={l.campaignId} className="growth-results-send">
                    <NextLink href={`/campaigns/${l.campaignId}`}>
                      <span className="growth-results-send-name">
                        <b>{l.name}</b>
                        <span>{l.startedAt ? <LocalTime at={l.startedAt} format="date" /> : l.subject}</span>
                      </span>
                      <span className="growth-results-track" aria-hidden="true">
                        <i style={{ inlineSize: `${Math.min(100, op * 100)}%` }} />
                        <em style={{ inlineSize: `${Math.min(100, Math.max(clicked * 100, l.clicked.n ? 1 : 0))}%` }} />
                      </span>
                      <span className="growth-results-send-value">{l.tracked ? (l.clicked.share === null ? figure(l.clicked.n) : `${(Math.round(clicked * 1000) / 10).toLocaleString("en-GB")}%`) : "Not tracked"}</span>
                    </NextLink>
                  </li>
                );
              })}
            </ol>
            <p className="growth-results-key">
              <span><i className="clicked" />Clicked</span>
              <span><i />Opened, at least</span>
            </p>
            <p className="growth-results-muted">{TRACKING_COPY.opensCaveat}</p>
          </>
        ) : (
          <EmptyState title="No email has gone yet" hint="Once one goes, it is here beside the sends after it." action={<NextLink className={buttonClass({ variant: "primary" })} href="/campaigns">Emails</NextLink>} />
        )}
      </section>
      <div className="growth-results-grid growth-results-soc">
        <section className="growth-results-section" aria-labelledby="results-growth">
          <SectionHead
            id="results-growth"
            title="Audience growth"
            aside={
              <>
                <NextLink href="/contacts">{`${figure(summary.contacts)} ${summary.contacts === 1 ? "person" : "people"}`}</NextLink>
                {lastFour ? `, ${figure(lastFour)} added in the last four weeks` : ", none added in the last four weeks"}
              </>
            }
          />
          <WeeksChart label="Contacts added, by week" weeks={audience.weeks.map((w) => dayWords(w, { axis: true }))} series={[{ label: "Added", values: audience.added }]} />
        </section>
        {posts.length ? (
          <section className="growth-results-section" aria-labelledby="results-social">
            <SectionHead id="results-social" title="Social posts" aside="Each network's own figures, never added together" />
            <ol className="growth-results-posts">
              {posts.map((p) => (
                <li key={p.id}>
                  <NextLink href={`/posts/${p.id}`} className="growth-results-post">
                    <span className="growth-results-post-thumb">
                      {p.picture ? (
                        <PhotoThumb src={p.picture} />
                      ) : (
                        <span className="growth-thumb growth-thumb-words" aria-hidden="true">
                          <NetworkMark channel={p.lines[0]!.network} size="lg" />
                        </span>
                      )}
                    </span>
                    <span className="growth-results-post-main">
                      <span className="growth-results-post-title">{p.name}</span>
                      <span className="growth-results-post-figures">
                        <LocalTime at={p.publishedAt} format="date" />
                        {p.lines.map((l) => (
                          <span key={l.network}>
                            <NetworkMark channel={l.network} size="sm" />
                            <b>{figure(l.value)}</b> {l.label}
                          </span>
                        ))}
                      </span>
                    </span>
                  </NextLink>
                </li>
              ))}
            </ol>
          </section>
        ) : null}
      </div>
    </>
  );
}

const wholeMonth = (from: string, to: string) => from.slice(8) === "01" && to === new Date(Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)), 0)).toISOString().slice(0, 10);
