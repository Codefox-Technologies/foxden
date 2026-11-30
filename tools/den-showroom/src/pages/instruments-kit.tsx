import { useState, type ReactNode } from "react";
import { Figure, Tiles } from "@brand/react/Figures";
import { EmptyState, StatTile } from "@brand/react/feedback";
import { MachineLine } from "@brand/react/MachineLine";
import { NowRule, WaitGauge } from "@brand/react/Now";
import { Help } from "@brand/react/Help";
import { Button, Card, buttonClass } from "@brand/react/controls";
import { CardBody, CardHeader } from "@brand/react/Card";
import { List, ListItem } from "@brand/react/List";
import { Link } from "@brand/react/Link";
import { Table, TBody, THead, Td, Th, Tr } from "@brand/react/Table";
import { Icon } from "@brand/react/icons";
import { docsHref, NO_DOCS_LINE, PUBLIC_DOCS } from "@brand/react/den-v9";
import { goCaps, goToLetters, isMac } from "@brand/react/keys";
import { everywhere, type ShortcutRow, type ShortcutSection } from "@brand/react/shortcuts";
import { Force, InUse, OpenStage, Page, Section, Specimen } from "../kit";
import { Preview } from "../examples";

/** Instruments on Culpeo's inbox, Fennec's pipeline and Arctic's day. Local state is demonstration state only. */
const states = ["hover", "focus", "pressed"] as const;
const forced = (state: (typeof states)[number]) => (state === "pressed" ? "hover pressed" : state);
const narrow = { width: "100%", maxWidth: 260 } as const;
const HERE = "/instruments-kit";
const minutes = (m: number) => (m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`);
const LINE = 60;
const BREACH = 240;

function Grid({ children }: { children: ReactNode }) { return <div className="sr-grid">{children}</div>; }

/* Culpeo's rail and one conversation's keys: the shortcut sheet a Help popover reads. */
const CULPEO_RAIL = [{ label: "Inbox", key: "i" }, { label: "People", key: "p" }, { label: "Reports", key: "r" }, { label: "Settings", key: "s" }];
function culpeoShortcuts(): ShortcutSection[] {
  const mac = isMac();
  return [
    everywhere(goToLetters(CULPEO_RAIL), { mac }),
    { title: "In a conversation", rows: [{ keys: ["r"], label: "Reply" }, { keys: ["a"], label: "Assign to me" }, { keys: [mac ? "⌘↵" : "Ctrl ↵"], label: "Send the reply" }] },
  ];
}
const ABOUT = <p>The conversations waiting in Northwind Outdoor's inbox: how many are open, who holds them and how long each has waited for a reply.</p>;

const isGoTo = (row: ShortcutRow) => !!row.sequence && row.keys[0] === "g" && row.keys.length === 2;

/** Help's open panel, drawn in place: the same markup Help.tsx renders inside its popover, so the two states read alike. */
function HelpPicture({ docs }: { docs: string | null }) {
  const href = docsHref(docs ?? PUBLIC_DOCS);
  return <OpenStage align="end">
    <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} aria-expanded="true"><Icon name="circle-help" />Help</button>
    <div className="fx-popover fx-help" role="dialog" aria-label="Help" data-side="bottom" data-align="end">
      <div className="fx-help-head"><h2>Help</h2></div>
      <div className="fx-help-page">{ABOUT}</div>
      {culpeoShortcuts().map(section => {
        const rows = section.rows.filter(row => !isGoTo(row));
        const jumps = section.rows.filter(isGoTo);
        return <section key={section.title} className="fx-help-section" aria-label={section.title}>
          <h3>{section.title === "Everywhere" ? "Shortcuts" : section.title}</h3>
          {rows.length > 0 && <dl className="fx-help-keys">{rows.map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.keys.map((key, i) => <span key={`${key}-${i}`}>{i > 0 && <span>{row.sequence ? "then " : "or "}</span>}<kbd className="fx-kbd">{key}</kbd></span>)}</dd></div>)}</dl>}
          {jumps.length > 0 && <>
            <h3 className="fx-help-go">Go to</h3>
            <dl className="fx-help-keys">{jumps.map(row => <div key={row.label}><dt>{row.label.replace(/^Go to /, "")}</dt><dd>{goCaps(row.keys[1] as string).map((key, i) => <span key={i}>{i > 0 && <span>then </span>}<kbd className="fx-kbd">{key}</kbd></span>)}</dd></div>)}</dl>
          </>}
        </section>;
      })}
      <p className="fx-help-docs">{href ? <a href={href} target="_blank" rel="noreferrer">Read the docs</a> : NO_DOCS_LINE}</p>
    </div>
  </OpenStage>;
}

const WAITING = [
  { id: "nw-48177", name: "Marcus Webb", topic: "Order NW-48177 held at the Daventry hub", waited: 270 },
  { id: "nw-48102", name: "Aisha Khan", topic: "Return label for a damaged tent", waited: 115 },
  { id: "nw-48190", name: "Tom Okafor", topic: "Change the delivery address", waited: 42 },
  { id: "nw-48201", name: "Sofia Reyes", topic: "Gift card balance", waited: 8 },
];

function Wait({ waited }: { waited: number }) {
  return <WaitGauge elapsed={waited} line={LINE} breach={BREACH}>{waited > BREACH ? `Waiting ${minutes(waited)}, past 4 hours` : `Waiting ${minutes(waited)}`}</WaitGauge>;
}

function InboxGlance() {
  const [mine, setMine] = useState<string[]>([]);
  const waiting = WAITING.filter(c => !mine.includes(c.id));
  const assigned = WAITING.filter(c => mine.includes(c.id));
  const unassigned = 3 - mine.length;
  return <div className="sr-stack" style={{ gap: 20 }}>
    <div className="sr-row" style={{ justifyContent: "flex-end" }}>
      <Help about={ABOUT} shortcuts={culpeoShortcuts()} docs="https://docs.codefox.ai/" />
    </div>
    <Tiles label="Conversations at a glance">
      <Figure lead name="Open conversations" value={12} unit="not resolved" detail="7 with people, 2 with the agent, 3 unassigned" href={HERE} />
      <Figure name="Unassigned" value={unassigned} detail={unassigned ? "Nobody is holding these, longest first" : "Everyone has someone"} tone={unassigned ? "attention" : "plain"} act={!!unassigned} href={HERE} />
      <Figure name="Reply overdue" value={2} unit="past 1 hour" detail="One is past the 4 hour breach" tone="urgent" href={HERE} />
      <Figure name="Resolved today" value={18} detail="11 by people, 7 by the agent" href={HERE} />
    </Tiles>
    <div className="sr-pair">
      <Card>
        <CardHeader title="Waiting for a reply" count={waiting.length} subtitle="Longest wait first. Reply within 1 hour; 4 hours is a breach." ruled />
        <CardBody>
          <NowRule label="now 10:19">queue refreshed 10:19:04</NowRule>
          <List label="Waiting conversations">{waiting.map(c => <ListItem key={c.id} title={c.name} sub={c.topic} meta={<Wait waited={c.waited} />} attention={c.waited > LINE} />)}</List>
          <div className="sr-row" style={{ marginTop: 12 }}><MachineLine compact by="Culpeo agent" when="10:12" /><Link href="#/conversation-kit">Review 2 handed to a person</Link></div>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Assigned to you" count={assigned.length} ruled />
        <CardBody>
          {assigned.length
            ? <List label="Your conversations">{assigned.map(c => <ListItem key={c.id} title={c.name} sub={c.topic} meta={<Wait waited={c.waited} />} />)}</List>
            : <EmptyState bare headingLevel={3} title="Nothing assigned to you" hint="Take the longest wait, or pick a conversation from the queue." action={<Button size="sm" variant="primary" onClick={() => setMine([WAITING[0]!.id])}>Take the longest wait</Button>} />}
          {assigned.length > 0 && <div className="sr-row" style={{ marginTop: 12 }}><Button size="sm" onClick={() => setMine([])}>Return to the queue</Button></div>}
        </CardBody>
      </Card>
    </div>
  </div>;
}

/** Arctic's day: finished meetings above the now rule, the next ones below it. */
function DayList() {
  return <List label="Today's meetings">
    <ListItem title="Pricing review with Halcyon Health" sub="Recorded, 26 transcript turns" meta="09:30" done />
    <ListItem title="Weekly pipeline" sub="Recorded" meta="11:00" done />
    <li style={{ padding: "4px 16px" }}><NowRule label="now 11:43">next meeting in 17 minutes</NowRule></li>
    <ListItem title="Lumenworks onboarding call" sub="Notetaker joins" meta="12:00" />
    <ListItem title="Vendor demo, rostering API" sub="Notetaker joins" meta="15:30" />
  </List>;
}

function Sparkles() { return <Icon name="sparkles" size={14} />; }

export function InstrumentsKitPage() {
  return <Page title="Instruments" lede="Figures that say what they count, the voice of anything a machine produced, the now marker and its gauges, a page's help and the empty state.">
    <InUse>
      <Section title="Northwind Outdoor support, Monday morning" lede="Culpeo's inbox at a glance: what is open, what is overdue, how long each conversation has waited and what is assigned to you. Take the longest wait to fill your empty list.">
        <Specimen wide caption="Culpeo inbox"><InboxGlance /></Specimen>
      </Section>
    </InUse>

    <Section title="Tiles" lede="An overview's lead figure and up to three tiles, each a link to the work it counts, filtered to it. A tile says what it counts: attention means it needs doing, urgent means act now, and past is a failure nobody can act on any more.">
      <Grid>
        <Specimen wide caption="An overview's summary"><Tiles label="Conversations at a glance">
          <Figure lead name="Open conversations" value={12} unit="not resolved" detail="7 with people, 2 with the agent, 3 unassigned" href={HERE} />
          <Figure name="Unassigned" value={3} detail="Nobody is holding these, longest first" tone="attention" act href={HERE} />
          <Figure name="Reply overdue" value={2} unit="past 1 hour" detail="None past the 4 hour breach yet" tone="attention" href={HERE} />
          <Figure name="Past close or gone cold" parts={[{ value: 2, unit: "past close", tone: "urgent" }, { value: 2, unit: "gone cold", tone: "attention" }]} detail="Past their close date, or quiet for 21 days" tone="urgent" href={HERE} />
        </Tiles></Specimen>
        <Specimen wide caption="Hero: up to five in a row on a wide frame"><Tiles label="Pipeline at a glance" layout="hero">
          <Figure lead name="Open pipeline" value="£1.2m" unit="across 22 deals" detail="Weighted £640k" href={HERE} />
          <Figure name="Won this quarter" value="£84k" detail="8 deals" href={HERE} />
          <Figure name="Going quiet" value={3} unit="deals" detail="No touch in 21 days" tone="attention" href={HERE} />
          <Figure name="Past close" value={2} unit="deals" detail="Close date has passed" tone="urgent" href={HERE} />
          <Figure name="Meetings booked" value={6} detail="This week" href={HERE} />
        </Tiles></Specimen>
        <Specimen caption="Plain link"><Tiles label="Recorded meetings"><Figure name="Recorded" value={9} unit="so far" detail="This week" href={HERE} /></Tiles></Specimen>
        <Specimen caption="Attention: needs doing"><Tiles label="Overdue replies"><Figure name="Reply overdue" value={2} unit="past 1 hour" detail="None past 4 hours" tone="attention" href={HERE} /></Tiles></Specimen>
        <Specimen caption="Attention, beside its action"><Tiles label="Unassigned conversations"><Figure name="Unassigned" value={3} detail="Longest first" tone="attention" act href={HERE} /></Tiles></Specimen>
        <Specimen caption="Urgent: act now"><Tiles label="Declined documents"><Figure name="Declined" value={1} detail="Reseller Addendum, needs your reply" tone="urgent" href={HERE} /></Tiles></Specimen>
        <Specimen caption="Past: nothing to act on"><Tiles label="Missed meetings"><Figure name="Not admitted" value={1} detail="Vendor demo, Sun 11 Oct: nobody let the notetaker in" tone="past" /></Tiles></Specimen>
        <Specimen caption="Two facts, one severity each"><Tiles label="Deals needing attention"><Figure name="Past close or gone cold" parts={[{ value: 2, unit: "past close", tone: "urgent" }, { value: 2, unit: "gone cold", tone: "attention" }]} detail="Past their close date, or quiet for 21 days" tone="urgent" href={HERE} /></Tiles></Specimen>
        {states.map(state => <Specimen key={state} caption={`Link tile: ${state}`}><Force state={forced(state)} target="a"><Tiles label={`Recorded, ${state}`}><Figure name="Recorded" value={9} unit="so far" detail="This week" href={HERE} /></Tiles></Force></Specimen>)}
        <Specimen caption="Urgent tile: focus"><Force state="focus" target="a"><Tiles label="Declined, focus"><Figure name="Declined" value={1} detail="Needs your reply" tone="urgent" href={HERE} /></Tiles></Force></Specimen>
        <Specimen caption="Narrow, long name"><div style={narrow}><Tiles label="Survey responses"><Figure name="Customer experience survey responses waiting for review" value={132} unit="responses" detail="Since the survey opened on 1 October" href={HERE} /></Tiles></div></Specimen>
      </Grid>
    </Section>

    <Section title="StatTile" lede="The older stat card, kept for screens that already use it; under v9 it wears the figure's look. New overview screens use Tiles.">
      <Grid>
        <Specimen wide caption="In a stat grid"><div className="fx-stat-grid">
          <StatTile label="Open deals" value="24" hint="Across 5 stages" />
          <StatTile label="Won this quarter" value="£84k" tone="success" hint="8 deals" />
          <StatTile label="Going quiet" value="3" tone="warning" hint="No touch in 21 days" />
          <StatTile label="Past close" value="2" tone="danger" hint="Close date has passed" href={HERE} />
        </div></Specimen>
        <Specimen caption="Neutral"><StatTile label="Responses" value="132" hint="Since 1 October" /></Specimen>
        <Specimen caption="Accent"><StatTile label="Completion rate" value="82%" tone="accent" hint="132 of 161 who started" /></Specimen>
        <Specimen caption="Good"><StatTile label="Signed this week" value="5" tone="success" hint="Since Monday" /></Specimen>
        <Specimen caption="Warn: says it aloud too"><StatTile label="Awaiting signature" value="4" tone="warning" hint="Oldest sent 6 days ago" /></Specimen>
        <Specimen caption="Bad: says it aloud too"><StatTile label="Declined" value="1" tone="danger" hint="Reseller Addendum" /></Specimen>
        {states.map(state => <Specimen key={state} caption={`Link: ${state}`}><Force state={forced(state)} target="a"><StatTile label="Past close" value="2" tone="danger" hint="Close date has passed" href={HERE} /></Force></Specimen>)}
        <Specimen caption="Narrow, long label"><div style={narrow}><StatTile label="Customer experience survey responses waiting for review" value="132" hint="Since the survey opened on 1 October" href={HERE} /></div></Specimen>
      </Grid>
    </Section>

    <Section title="MachineLine" lede="The one voice for anything a machine produced: who wrote it, from what, and when, with no colour of its own. Put it under the conclusion it qualifies; the compact line sits beside the link where it acts.">
      <Grid>
        <Specimen wide caption="Under a conclusion"><Card><CardBody>
          <div className="sr-stack">
            <p style={{ margin: 0, fontSize: 18 }}>Halcyon is ready to move to per-site pricing if the contract guarantees UK hosting.</p>
            <MachineLine when="yesterday 11:33" dateTime="2026-11-01T11:33">Arctic, from the 26 transcript turns</MachineLine>
            <Link href="#/time-kit" standalone>Show the transcript</Link>
          </div>
        </CardBody></Card></Specimen>
        <Specimen caption="Compact, beside the link where it acts"><div className="sr-row"><MachineLine compact by="Machine flagged" icon={<Sparkles />} when="10:19" /><Link href="#/table-kit">Review 3 of 132 as spam</Link></div></Specimen>
        <Specimen caption="In a table row"><Table caption="Survey responses">
          <THead><Tr><Th>Response</Th><Th numeric>Received</Th></Tr></THead>
          <TBody><Tr><Td><div className="sr-stack" style={{ gap: 6 }}><span>"Win a free cruise, click here"</span><MachineLine compact by="Machine flagged" icon={<Sparkles />} when="10:19" /></div></Td><Td numeric>10:18</Td></Tr></TBody>
        </Table></Specimen>
        <Specimen caption="Full line"><MachineLine when="yesterday 11:33">Arctic, from the 26 transcript turns, not yet reviewed</MachineLine></Specimen>
        <Specimen caption="Compact"><MachineLine compact by="Culpeo agent" when="2 min ago" /></Specimen>
        <Specimen caption="Who only"><MachineLine by="Machine generated" /></Specimen>
        <Specimen caption="Who and when"><MachineLine by="Machine summarised" when="today 11:29" dateTime="2026-11-02T11:29" /></Specimen>
        <Specimen caption="Narrow, long source"><div style={narrow}><MachineLine when="today 11:29">Cape, from the 41 minute recording of the Northwind support line, not yet reviewed by a person</MachineLine></div></Specimen>
      </Grid>
    </Section>

    <Section title="NowRule" lede="Now, drawn across a list: an ink tag, an optional line of context, then a hairline to the end. Only ink means now, and the rule never moves on its own; the product passes the time.">
      <Grid>
        <Specimen wide caption="Across a list, between done and next"><DayList /></Specimen>
        <Specimen caption="Tag only"><div style={{ width: "100%" }}><NowRule label="now 11:43" /></div></Specimen>
        <Specimen caption="With a line of context"><div style={{ width: "100%" }}><NowRule label="now 11:43">last event 11:43:36</NowRule></div></Specimen>
        <Specimen caption="Narrow, long context"><div style={narrow}><NowRule label="now · Thu 15 Oct 11:42">next renewal due in 6 days, Crescent Pay</NowRule></div></Specimen>
      </Grid>
    </Section>

    <Section title="WaitGauge" lede="How long something has waited against two limits: plain under the reply line, attention past it and urgent past the breach. Its words carry the time, so the gauge is never read by colour alone.">
      <Grid>
        {[0, 24, LINE, 115, BREACH, 270].map(waited => <Specimen key={waited} caption={waited === 0 ? "Just arrived" : waited < LINE ? "Under the 1 hour reply line" : waited === LINE ? "At the reply line" : waited < BREACH ? "Past the reply line" : waited === BREACH ? "At the 4 hour breach" : "Past the breach"}>
          <WaitGauge elapsed={waited} line={LINE} breach={BREACH}>{waited ? `Waiting ${minutes(waited)}` : "Just arrived"}</WaitGauge>
        </Specimen>)}
        <Specimen wide caption="In a list, longest wait first"><List label="Waiting conversations">{WAITING.map(c => <ListItem key={c.id} title={c.name} sub={c.topic} meta={<Wait waited={c.waited} />} attention={c.waited > LINE} />)}</List></Specimen>
        <Specimen caption="Narrow, long words"><div style={narrow}><WaitGauge elapsed={180} line={LINE} breach={BREACH}>Waiting 3h for a reply from the warehouse team</WaitGauge></div></Specimen>
      </Grid>
    </Section>

    <Section title="Help" lede="The Help button in every top bar, and the ? key, open what this page shows, its shortcuts and the docs. With no docs site set for the instance, Help opens the public docs.">
      <Grid>
        <Specimen caption="With a docs site"><Help about={ABOUT} shortcuts={culpeoShortcuts()} docs="https://docs.codefox.ai/" /></Specimen>
        <Specimen caption="No docs site set: the public docs"><Help about={ABOUT} shortcuts={culpeoShortcuts()} docs={null} /></Specimen>
        <Specimen caption="Trigger: focus"><Force state="focus" target="button"><Help about={ABOUT} shortcuts={culpeoShortcuts()} docs={null} /></Force></Specimen>
        <Specimen wide caption="Open with a docs site, drawn in place"><HelpPicture docs="https://docs.example/" /></Specimen>
        <Specimen wide caption="Open with no docs site, the public docs, drawn in place"><HelpPicture docs={null} /></Specimen>
      </Grid>
    </Section>

    <Section title="EmptyState" lede="Why a surface is empty and what to do next. The fox marks the moment: asleep when there is nothing here yet, searching when a filter matched nothing. Inside a card it drops its frame.">
      <Grid>
        <Specimen caption="Nothing here yet: the fox asleep"><EmptyState title="No forms yet" hint="A form you create appears here, with its responses." /></Specimen>
        <Specimen caption="A filter matched nothing: the fox searches"><EmptyState filtered title="No documents match" hint="Nothing is declined in the last 30 days." action={<Button size="sm">Clear filters</Button>} /></Specimen>
        <Specimen caption="Waiting: the fox listens"><EmptyState moment="waiting" title="No replies yet" hint="Marcus usually replies within a day of opening his link." /></Specimen>
        <Specimen caption="With an action"><EmptyState title="No meetings recorded" hint="Connect a calendar and the notetaker joins your next meeting." action={<Button variant="primary">Connect a calendar</Button>} /></Specimen>
        <Specimen caption="A hint with a link"><EmptyState title="No signatures this week"><p>Documents you send appear here as they are signed. <Link href="#/actions-kit">Send a document</Link></p></EmptyState></Specimen>
        <Specimen caption="Inside a card: bare"><Card><CardHeader title="Action items" count={0} ruled /><CardBody><EmptyState bare headingLevel={3} title="No action items" hint="Arctic lists commitments from the transcript here." /></CardBody></Card></Specimen>
        <Specimen caption="Narrow, long text"><div style={narrow}><EmptyState filtered title="No customer experience survey responses match these filters" hint="Try a wider date range, or include responses that are still in progress." action={<Button size="sm">Clear all filters</Button>} /></div></Specimen>
      </Grid>
    </Section>
    <Section title="Fox and FoxRun" lede="Place a fox by moment, never by gesture: the moment says what the screen is, such as empty, waiting or welcome, and the gesture follows from it. EmptyState draws its own. SuiteKeys mounts FoxRun, so a product never places it.">
      <Specimen caption="The welcome moment"><Preview of="Fox/Fox" /></Specimen>
    </Section>
  </Page>;
}
