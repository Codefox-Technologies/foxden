import { useState, type ReactNode } from "react";
import { HeadBand, ScopeLine, SectionHead } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";
import { Figure, FiguresBand, Tiles } from "@brand/react/Figures";
import { Card, CardHeader, CardBody, CardFooter, Button, Chip } from "@brand/react/controls";
import { DetailLayout } from "@brand/react/Layouts";
import { ChartFrame } from "@brand/react/ChartFrame";
import { BarChart, DivergingBars, HBars, Funnel, PartsBar, RankedBars, Legend, type ChartPart, type ChartTone } from "@brand/react/Charts";
import { TimeAxis, type AxisLane, type AxisMark } from "@brand/react/Now";
import { Alert, Insight, Meter } from "@brand/react/Notice";
import { MachineLine } from "@brand/react/MachineLine";
import { ToolbarBand } from "@brand/react/ToolbarBand";
import { Segmented } from "@brand/react/Filter";
import { List, ListItem } from "@brand/react/List";
import { Avatar } from "@brand/react/Avatar";
import { Dot, Threshold, LogoTile, Urgency } from "@brand/react/Marks";
import { Link } from "@brand/react/Link";
import { Icon } from "@brand/react/icons";
import { toast } from "@brand/react/Toaster";
import { labUrl } from "../products";
import { LibraryGaps } from "./gaps";
import { ST, SHORT, FUN, DATED, DAILY, NPS, OVERALL, ROLE, FEATURES, TEAM, SINCE, COLS, MATRIX, RANKS, DRAFTS_AT, SUBMITTED, ONE_CHANGE } from "./overviews-data";

const preview = (name: string) => toast(`${name} is a preview action.`);
const fmt = (n: number) => new Intl.NumberFormat("en-US").format(n).replaceAll(",", " ");
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const stageTone = (i: number) => `stage-${i + 1}` as ChartTone;
const board = labUrl("fennec-opportunities");

function ChartCard({ title, subtitle, aside, figure, footer, children }: { title: string; subtitle?: string; aside?: ReactNode; figure?: ReactNode; footer?: ReactNode; children?: ReactNode }) {
  return <Card><CardHeader title={title} subtitle={subtitle} aside={aside} figure={figure} /><CardBody>{children}</CardBody>{footer != null && <CardFooter>{footer}</CardFooter>}</Card>;
}

const now = Date.parse("2026-10-15T11:42:00Z");
const lanes: AxisLane[] = ST.map(([name, count, , , hue], i) => {
  const items = DATED.filter(d => d[3] === i);
  return {
    id: String(i), name: <Dot hue={hue}>{name}</Dot>, detail: `${items.length} of ${count} dated`,
    marks: items.map(([company, value, date]): AxisMark => {
      const days = Math.floor((Date.parse(`${date}T23:59:00Z`) - now) / 86400000);
      const compact = `${value % 1000 ? (value / 1000).toFixed(1) : value / 1000}k`;
      return { at: Date.parse(`${date}T12:00:00Z`), label: company, hue: `stage-${i + 1}` as AxisMark["hue"], size: Math.round(6 + Math.sqrt(value / 120000) * 10), tone: days < 0 ? "urgent" : days < 7 ? "attention" : "plain", note: days < 0 ? `${compact} · ${-days}d past close` : days < 7 ? `${compact} · ${days === 1 ? "closes tomorrow" : `in ${days}d`}` : compact };
    }),
  };
});
const weightedParts: ChartPart[] = ST.map(([, , value, weight], i) => ({ label: SHORT[i], value: value * weight / 100, tone: stageTone(i) }));

export function FennecOverview() {
  return <>
    <HeadBand composition="overview">
      <PageHeader size="overview" title="Overview" description="Thursday 15 October · whole sales team · pipeline since 1 Sept 2026" actions={<>
        <Button onClick={() => preview("Filter by person")}><Icon name="list-filter" />Filter by person</Button>
        <Button onClick={() => preview("Customise")}><Icon name="sliders-horizontal" />Customise</Button>
        <Button variant="primary" onClick={() => preview("Open task list")}><Icon name="square-check-big" />Open task list</Button>
      </>} />
      <ScopeLine icon={<Icon name="users" />} scope="Whole sales team">, Codefox Services pipeline · live, updated 11:42</ScopeLine>
      <Tiles label="Pipeline summary">
        <Figure lead icon={<Icon name="scale" />} name="Weighted pipeline" value="132 250" unit="USD" href={board} foot="Deal value × its stage weight · 22 open">
          <ChartFrame height={8}>{width => <PartsBar label="Weighted pipeline by stage" parts={weightedParts} width={width} size="sm" showLegend={false} interactive={false} tableView="hidden" />}</ChartFrame>
          <Legend items={weightedParts.map(part => ({ ...part, value: `${Math.round(part.value / 1000)}k` }))} />
        </Figure>
        <Figure name="Total pipeline" value="900 500" unit="USD" detail="Full value of the 22 open opportunities, by stage" href={board}>
          <ChartFrame height={8}>{width => <PartsBar label="Total pipeline by stage" parts={ST.map(([label, , value], i) => ({ label, value, tone: stageTone(i) }))} width={width} size="sm" showLegend={false} interactive={false} tableView="hidden" />}</ChartFrame>
        </Figure>
        <Figure name="Expected commission" value="19 838" unit="USD" detail="The agreed share of the weighted pipeline, rounded to the dollar" />
        <Figure name="Past close or gone cold" parts={[{ value: 2, unit: "past close", tone: "urgent" }, { value: 2, unit: "gone cold", tone: "attention" }]} detail="Past their close date, or no activity for 21 days" tone="urgent">
          <LogoTile name="Verde Mobility" size="sm" /> Verde Mobility <Urgency tone="urgent">4 days past close</Urgency>
        </Figure>
      </Tiles>
    </HeadBand>
    <div className="acceptance-fennec-overview">
      <Card>
        <CardHeader title="Close dates" aside="13 dated · 656 500 USD" actions={<Link href={board} standalone>Open board</Link>} />
        <CardBody><Threshold>Marked within 7 days of the close date, and once it has passed · a square's area is the deal's value</Threshold>
          <TimeAxis label="Open deals by close date, per stage" span={{ start: Date.parse("2026-09-28"), end: Date.parse("2026-12-02") }} now={now} nowLabel="now · Thu 15 Oct 11:42" soonUntil={Date.parse("2026-10-22")} lanes={lanes} labelFit="shift" />
        </CardBody>
        <CardFooter actions={<Link href={board} standalone>Show them on the board</Link>}>9 more open deals have no close date, all in Qualified, 244 000 USD · 2 have gone cold, no activity for 21 days or more</CardFooter>
      </Card>
      <DetailLayout asideTitle="Pipeline and team" main={<div className="acceptance-stack">
        <FiguresBand label="Outreach" action={<Button onClick={() => preview("Set targets")}><Icon name="target" />Set targets</Button>}>
          <Figure icon={<Icon name="phone-outgoing" />} name="Outreach calls today" value="0" unit="calls" detail="No daily target yet" />
          <Figure icon={<Icon name="phone" />} name="Outreach calls this week" value="0" unit="calls" detail="No weekly target yet" />
          <Figure icon={<Icon name="user-plus" />} name="New leads processed today" value="0" unit="first touched today" />
        </FiguresBand>
        <Card><CardHeader title="Codefox Services pipeline" actions={<Link href={board} standalone>Open board</Link>} /><CardBody>
          <ChartFrame height={260}>{width => <HBars label="Pipeline value and weighted value" width={width} height={260} size="lg" format={value => `${fmt(value)} USD`} rows={ST.map(([label, count, value, weight], i) => ({ label: `${label} · ${count}`, value, weighted: value * weight / 100, tone: stageTone(i) }))} />}</ChartFrame>
          <Legend items={[{ label: "Stage value (pale)", tone: "neutral" }, { label: "Weighted value (strong), each in its stage colour", tone: "accent" }]} />
        </CardBody></Card>
        <Card><CardHeader title="Leads to date" count={22} actions={<Segmented label="Leads by" size="sm" value="Stage" options={["Stage", "Source", "Region"]} onValueChange={value => preview(`${value} lead breakdown`)} />} /><CardBody>
          <Funnel compact startLabel="all leads" label="Leads to date" steps={FUN.map(([label, value, current]) => ({ label: `${label} · ${current} now`, value }))} />
        </CardBody><CardFooter>Also <Chip tone="quiet">No-show 0</Chip><Chip tone="info">Nurture 1</Chip><Chip tone="quiet">Disqualified 2</Chip></CardFooter></Card>
      </div>} aside={<>
        <Insight icon={<Icon name="chart-pie" />} title="Pipeline concentration" facts={[{ icon: <Icon name="layers" />, value: "89 300 USD", label: "in Proposal and Negotiation" }, { icon: <Icon name="calendar-clock" />, value: "262 500 USD", label: "closing in October" }]} provenance={<MachineLine by="Computed" icon={<Icon name="calculator" />} when="11:42 · not a forecast">from the 22 open deals</MachineLine>} action={<Link href={board} standalone>Open the board</Link>}>
          Two thirds of the weighted pipeline sits in Proposal and Negotiation. Kestrel Health closes tomorrow.
        </Insight>
        <Card><CardHeader title="Team" aside="open · weighted USD" /><List label="Team weighted pipeline">{[
          ["Youssef Amari", 4, "60 650"], ["Anselm Clarke", 11, "36 000"], ["Maya Chen", 4, "24 850"], ["Priya Raman", 3, "10 750"],
        ].map(([name, count, value]) => <ListItem key={name} title={String(name)} lead={<Avatar name={String(name)} size="lg" />} sub={`${count} open`} trail={value} />)}</List></Card>
      </>} />
    </div>
  </>;
}

const daily = Array.from({ length: 45 }, (_, i) => new Date(Date.UTC(2026, 8, i + 1)).toISOString().slice(0, 10));
const dailyValues = daily.map(date => (DAILY as Record<string, number>)[date] ?? 0);
const totalNps = sum(NPS), detractors = sum(NPS.slice(0, 7)), passives = NPS[7] + NPS[8], promoters = NPS[9] + NPS[10];
const weekends = daily.flatMap((date, i) => [0, 6].includes(new Date(date).getUTCDay()) ? [{ from: i, to: i, label: "Weekend" }] : []);
const npsParts: ChartPart[] = [{ label: "Promoters", value: promoters, tone: "diverging-5" }, { label: "Passives", value: passives, tone: "diverging-3" }, { label: "Detractors", value: detractors, tone: "diverging-1" }];
const averageNps = (sum(NPS.map((count, i) => count * i)) / totalNps).toFixed(1);
const teamBins = Array.from({ length: 8 }, (_, i) => ({ label: `${i * 5 + 1}–${i * 5 + 5}`, value: sum(Object.entries(TEAM).filter(([size]) => +size >= i * 5 + 1 && +size <= i * 5 + 5).map(([, count]) => count)) }));
const quarters = Array.from({ length: 15 }, (_, i) => { const year = 2023 + Math.floor(i / 4), quarter = i % 4 + 1; return { label: `Q${quarter} ${year}`, value: sum(Object.entries(SINCE).filter(([date]) => +date.slice(0, 4) === year && Math.ceil(+date.slice(5) / 3) === quarter).map(([, count]) => count)) }; });

function CountBars({ label, values, total }: { label: string; values: Readonly<Record<string, number>>; total?: number }) {
  return <ChartFrame height={Object.keys(values).length * 40}>{width => <HBars label={label} width={width} total={total} rows={Object.entries(values).map(([name, value]) => ({ label: `${name} · ${Math.round(value / 132 * 100)}%`, value }))} />}</ChartFrame>;
}

export function PampasResults() {
  const [filter, setFilter] = useState("all");
  return <>
    <HeadBand composition="overview">
      <PageHeader title="Customer experience survey Q3" description="Summary of 132 responses since 1 Sep · cx-survey-q3 · 4 pages, 11 questions" actions={<>
        <Button onClick={() => preview("Back to builder")}><Icon name="hammer" />Back to builder</Button><Button onClick={() => preview("Export CSV")}><Icon name="download" />Export CSV</Button><Button variant="primary" onClick={() => preview("View responses")}><Icon name="inbox" />View responses</Button>
      </>} />
      <ToolbarBand label="Responses">
        <Segmented label="Responses" value={filter} onValueChange={setFilter} options={[{ value: "all", label: "All", hint: 132 }, { value: "spam", label: "Suspected spam", hint: 3 }, { value: "deleted", label: "Deleted", hint: 0 }]} />
        <Button onClick={() => preview("Filter")}><Icon name="list-filter" />Filter</Button>
        <MachineLine by="Machine flagged" when="10:19" compact /><Link href="#/acceptance/pampas-results" onClick={event => { event.preventDefault(); setFilter("spam"); }}>Review 3 of 132 as spam</Link>
        <Threshold>1 Sep to 15 Oct 2026 · 45 days · as of 10:19 today</Threshold>
      </ToolbarBand>
      <Tiles layout="hero" label="Survey summary">
        <Figure lead icon={<Icon name="gauge" />} name="Net Promoter Score" value={`+${Math.round((promoters - detractors) / totalNps * 100)}`} foot={`Average score, 0 to 10 · ${averageNps} / 10`}>
          <ChartFrame height={8}>{width => <PartsBar label="NPS response groups" width={width} size="sm" interactive={false} tableView="hidden" parts={npsParts} showLegend={false} />}</ChartFrame>
          <Legend items={npsParts} />
        </Figure>
        <Figure name="Responses" value={132} detail="35 in the last 7 days" />
        <Figure name="Completion rate" value={82} unit="%" detail="132 of 161 who started"><Meter label="Completion rate" value={82} max={100} tone="success" inline /></Figure>
        <Figure name="Median duration" value="5m 23s" detail="Middle half 3m 22s to 6m 52s; bar runs fastest 1m 32s to slowest 8m 24s"><Meter label="Median duration" value={323.5} min={91.7} max={504.4} range={[202.3, 412.4]} tick={323.5} tone="accent" inline /></Figure>
        <Figure name="Drop-off peak" value={14} unit="drafts" tone="attention" detail="On Your experience, page 2" foot="29 unfinished drafts in all" />
      </Tiles>
    </HeadBand>
    <div className="acceptance-pampas-results">
      <SectionHead title="At a glance" aside="Volume, loyalty, drop-off and satisfaction across all four pages" />
      <DetailLayout asideTitle="Loyalty" main={<ChartCard title="Responses over time" subtitle="Submissions per day, with the 7-day average" footer="Busiest day 14 Oct, 12 · Last 7 days 35 vs 24 the week before · Weekends shaded">
        <ChartFrame height={298}>{width => <BarChart label="Responses over time" width={width} height={298} categories={daily.map(date => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(date)))} series={[{ label: "Daily", values: dailyValues, tone: "accent" }]} bands={weekends} average={{ window: 7, label: "7-day average", fullWindow: true }} />}</ChartFrame>
      </ChartCard>} aside={<ChartCard title="How likely are you to recommend us to a colleague?" subtitle="132 answers on a 0 to 10 scale" aside={<><Icon name="gauge" size={14} />Opinion scale</>} footer={`Average ${averageNps} · Most common 8 · 0 Not at all likely · 10 Extremely likely`}>
        <ChartFrame height={298}>{width => <BarChart label="Likelihood to recommend" width={width} height={298} categories={NPS.map((_, i) => String(i))} series={[{ label: "Responses", values: NPS }]} groups={[
          { label: "Detractors", from: 0, to: 6, tone: "diverging-1", value: detractors },
          { label: "Passives", from: 7, to: 8, tone: "diverging-3", value: passives },
          { label: "Promoters", from: 9, to: 10, tone: "diverging-5", value: promoters },
        ]} />}</ChartFrame>
      </ChartCard>} />
      <DetailLayout asideTitle="Satisfaction" main={<ChartCard title="Where people stop" subtitle="161 started · each page, how many reached it and left there" aside={<><Icon name="filter" size={14} />Drop-off</>} footer="Drafts are kept for 30 days, so drop-off is a rolling window.">
        <Funnel compact dropOff label="Reached each page" steps={[...DRAFTS_AT.map(([label], i) => ({ label, value: 161 - sum(DRAFTS_AT.slice(0, i).map(([, n]) => n)) })), { label: "Submitted", value: SUBMITTED }]} />
      </ChartCard>} aside={<ChartCard title="How satisfied are you with each of these?" subtitle="132 answers per row · share of each answer, centred on neutral" aside={<><Icon name="grid-3x3" size={14} />Matrix</>} footer="Net is happy minus unhappy. Reliability leads, Pricing is the only net negative.">
        <DivergingBars label="Satisfaction by area" categories={COLS.map(([, label]) => label)} rows={MATRIX.map(([name, counts]) => ({ label: name, values: COLS.map(([key]) => counts[key]) }))} />
      </ChartCard>} />
      <SectionHead title="About your team" aside="Page 1 · 3 questions" />
      <DetailLayout asideTitle="Team history" main={<div className="acceptance-stack">
        <ChartCard title="Which best describes your role?" subtitle="132 answers · pick one"><CountBars label="Role" values={ROLE} /></ChartCard>
        <ChartCard title="How many people on your team use the product each week?" subtitle="132 answers" footer="Median 9 · Mean 12.3 · Range 3 to 37"><ChartFrame height={170}>{width => <BarChart label="Team size" width={width} height={170} categories={teamBins.map(bin => bin.label)} series={[{ label: "Answers", values: teamBins.map(bin => bin.value), tone: "accent" }]} />}</ChartFrame></ChartCard>
      </div>} aside={<ChartCard title="Roughly when did your team start using us?" subtitle="132 answers, by quarter" footer="Earliest Feb 2023 · Latest Aug 2026"><ChartFrame height={170}>{width => <BarChart label="Customer since" width={width} height={170} categories={quarters.map(quarter => quarter.label)} series={[{ label: "Answers", values: quarters.map(quarter => quarter.value), tone: "accent" }]} />}</ChartFrame></ChartCard>} />
      <SectionHead title="Your experience" aside="Page 2 · 4 questions, two shown above" />
      <DetailLayout asideTitle="Features" main={<ChartCard title="How would you rate the product overall?" subtitle="132 answers on a 1 to 5 rating" figure="3.9 average"><CountBars label="Overall rating" values={Object.fromEntries(([5, 4, 3, 2, 1] as const).map(score => [`${score} ${score === 5 ? "Excellent" : score === 1 ? "Poor" : ""}`, OVERALL[score]]))} /></ChartCard>} aside={<ChartCard title="Which features does your team rely on?" subtitle="132 respondents · pick any, so shares add up past 100%"><CountBars label="Features" values={FEATURES} total={132} /></ChartCard>} />
      <SectionHead title="What comes next" aside="Page 3 · 2 questions" />
      <DetailLayout asideTitle="Written answers" main={<ChartCard title="Put these roadmap themes in order of importance" subtitle="132 rankings · ordered by mean rank, lower is more important" footer="AI summaries ranked first by 82 of 132 (62%). The other three sit within 0.1 of each other.">
        <RankedBars label="Roadmap themes by mean rank" ranks={["Ranked 1st", "2nd", "3rd", "4th"]} rows={Object.entries(RANKS).map(([label, counts]) => ({ label, values: counts }))} />
      </ChartCard>} aside={<ChartCard title="If you could change one thing, what would it be?" subtitle="105 answers · identical answers grouped" aside={<><Icon name="text" size={14} />Long text</>} footer="Top 6 of 15 distinct answers · Open in Responses to read all 105">
        <List label="Top six answers" variant="striped">{ONE_CHANGE.slice(0, 6).map(([text, count]) => <ListItem key={text} title={text} wrap trail={<Meter label={`${count} identical answers`} value={count} max={13} tone="accent" inline />} meta={count} />)}</List>
      </ChartCard>} />
      <SectionHead title="Staying in touch" aside="Page 4 · 2 questions" />
      <DetailLayout asideTitle="Contact details" main={<ChartCard title="May we follow up with you about your answers?" subtitle="132 answers · yes or no" footer="55% said yes"><ChartFrame height={38}>{width => <PartsBar label="Follow-up permission" width={width} parts={[{ label: "Yes · 73", value: 73, tone: "accent" }, { label: "No · 59", value: 59, tone: "neutral" }]} />}</ChartFrame></ChartCard>} aside={<ChartCard title="Which email should we use?" subtitle="Shown only to people who said yes" figure="73 answers" footer="Every one of the 73 who agreed left an address." />} />
      <Alert title="No written summary on this instance" tone="info" live="off" action={<Button size="sm" onClick={() => preview("Instance settings")}><Icon name="settings" />Instance settings</Button>}>A summary of the free-text answers needs ANTHROPIC_API_KEY and PAMPAS_AI_MODEL. Until then this page shows only what the answers count.</Alert>
      <LibraryGaps gaps={[
      ]} />
    </div>
  </>;
}
