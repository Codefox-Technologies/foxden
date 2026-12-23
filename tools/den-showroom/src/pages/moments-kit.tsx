import { AgainstUsual } from "@brand/react/AgainstUsual";
import { Icon } from "@brand/react/icons";
import { LiveFeed } from "@brand/react/LiveFeed";
import { StoryCard } from "@brand/react/StoryCard";
import { WeekCard, WeekGrid } from "@brand/react/WeekGrid";
import { InUse, Page, Section, Specimen } from "../kit";
import type { PageProps } from "./index";

/**
 * Stories and weeks: a result told as a story with a figure against the usual beside it, a planner's week with a line
 * for now, and a small live feed of who just did what. Northwind Outdoor's November newsletter and its week.
 */

const WEEK = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"];
const NOW = "2026-12-03T08:20:00Z";

const usualRows = [
  { label: "Opened", note: "Lower than your usual 55%", tone: "worse" as const, value: 32, usual: 55, max: 100, valueLabel: "32%", usualLabel: "55%" },
  { label: "Clicked", note: "A little under your usual 9%", tone: "worse" as const, value: 5.7, usual: 9, max: 30, valueLabel: "5.7%", usualLabel: "9%" },
  { label: "Unsubscribed", note: "Higher: usually under 1", tone: "worse" as const, value: 3, usual: 0.5, max: 6, valueLabel: "3 people", usualLabel: "under 1" },
  { label: "Delivered", note: "Better than your usual 88%", tone: "better" as const, value: 98, usual: 88, max: 100, valueLabel: "98%", usualLabel: "88%" },
];

const story = (
  <StoryCard
    kicker="The November newsletter, sent 26 Nov"
    headline="One in three opened it, and the winter checks took most of the clicks."
    people={{ clicked: 3, opened: 14, notYet: 36 }}
    chips={[{ value: 3, label: "people clicked" }, { value: 9, label: "clicks in all" }, { value: 3, label: "unsubscribed" }, { value: 1, label: "marked it as spam" }]}
    steps={[{ value: 59, label: "sent" }, { value: 53, label: "delivered" }, { value: 17, label: "opened" }, { value: 3, label: "clicked" }]}
  />
);

const thumb = (hue: string) => <span style={{ display: "block", width: "100%", height: "100%", background: `var(--fx-${hue})` }} />;

const week = (
  <WeekGrid
    label="Week of 30 November"
    now={NOW}
    timeZone="UTC"
    live={false}
    laneLabel="Always on"
    style={{ height: 620 }}
    days={WEEK.map((date, i) => ({
      date,
      count: [2, 1, 0, 1, 1, 0, 0][i],
      lane: <><Icon name="route" size={12} /><b>{[4, 2, 3, 2, 3, 1, 1][i]}</b> welcome emails</>,
      closed: i >= 5,
      note: i >= 5 ? "Shop closed" : undefined,
    }))}
    items={[
      { id: "a", date: WEEK[0], minute: 8 * 60 + 15, content: <WeekCard thumb={thumb("accent-soft-2")} meta="08:15" title="What fitters check first" href="#/moments-kit" /> },
      { id: "b", date: WEEK[0], minute: 8 * 60 + 30, content: <WeekCard thumb={thumb("panel")} meta="08:30" title="2027 price book, newsletter readers" href="#/moments-kit" /> },
      { id: "c", date: WEEK[1], minute: 10 * 60, content: <WeekCard thumb={thumb("accent-line")} meta="10:00" title="Last week for a free winter check" href="#/moments-kit" /> },
      { id: "d", date: WEEK[3], minute: 9 * 60, content: <WeekCard waiting thumb={thumb("accent-soft")} meta="Waiting, 09:00" title="Bay of the week: the trade counter" href="#/moments-kit" /> },
      { id: "e", date: WEEK[4], minute: 12 * 60, content: <WeekCard thumb={thumb("surface-2")} meta="12:00" title="Open day: three weeks to go" href="#/moments-kit" /> },
      { id: "f", date: WEEK[2], minute: 14 * 60, content: <WeekCard ghost meta={<><Icon name="plus" size={12} />Bay of the week</>} title="Week 5 has no post" onClick={() => {}} /> },
    ]}
  />
);

const feed = (
  <LiveFeed
    line="people moving through"
    entries={[
      { id: "1", at: "08:19", who: "Nina Hale", what: "opened Email 1" },
      { id: "2", at: "08:16", who: "Vic Royce", what: "joined, got Email 1" },
      { id: "3", at: "08:11", who: "Sam Fenwick", what: "moved on to Email 2" },
      { id: "4", at: "08:02", who: "Dina Ingram", what: "clicked in Email 2" },
      { id: "5", at: "07:54", who: "Zara Banks", what: "finished" },
    ]}
  />
);

export function MomentsKitPage(_: PageProps) {
  return <Page title="Stories and weeks" lede="The moments that make a results screen, a planner's week and a running journey feel alive: a result told as one sentence on the species' deep, the figures against the usual, a week with a line for now, and who just did what. Each moves once, quietly, and stands still under reduced motion.">
    <InUse>
      <Section title="A newsletter's results" lede="The story leads with the sentence a person would say; the figures beside it say how this send compares with the last four.">
        <Specimen caption="Story card and against your usual, side by side" wide>
          <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.35fr) minmax(0, 1fr)", gap: 20, alignItems: "stretch" }}>
            {story}
            <AgainstUsual title="Against your usual" aside="Your last four sends" rows={usualRows}
              foot={<><Icon name="users" size={14} /><span><b>83</b> people on the Newsletter were not sent it: no yes yet, or on Do not mail.</span></>} />
          </div>
        </Specimen>
      </Section>
    </InUse>
    <Section title="Story card" lede="A kicker, the sentence, a dot per person reached (clicked, opened, not yet), chips of the other figures and the way down. Past three hundred people each dot stands for several, and the key says how many.">
      <div className="sr-grid">
        <Specimen caption="A send with clicks">{story}</Specimen>
        <Specimen caption="Many people: each dot is several">
          <StoryCard kicker="Spring catalogue, sent 2 Mar" headline="Most of the list opened it within a day." people={{ clicked: 410, opened: 1820, notYet: 970 }} steps={[{ value: "3,200", label: "delivered" }, { value: "2,230", label: "opened" }]} />
        </Specimen>
        <Specimen caption="The sentence alone, before anyone has opened it">
          <StoryCard kicker="Holiday hours, sent a minute ago" headline="It is on its way to 123 people." />
        </Specimen>
      </div>
    </Section>
    <Section title="Against usual" lede="A word note under each figure says how it compares; the tone only repeats it. The usual is the tick on the bar. Bare, inside a card the page already draws.">
      <div className="sr-grid">
        <Specimen caption="Worse and better"><AgainstUsual title="Against your usual" aside="Your last four sends" rows={usualRows} /></Specimen>
        <Specimen caption="Bare, no heading"><AgainstUsual bare rows={usualRows.slice(0, 2)} /></Specimen>
      </div>
    </Section>
    <Section title="Week grid" lede="Seven days over a working window of hours that fills its height. Things close together share their day side by side; the weekend here is closed and greyed; the line for now crosses Thursday at 08:20, bold over today.">
      <Specimen caption="A week with a line for now" wide>{week}</Specimen>
    </Section>
    <Section title="Week card" lede="The card a thing wears in the week: a thumbnail, a small line of state, time and channels, and the title. Ringed when it waits for a person, dashed for a gap in a series.">
      <div className="sr-grid">
        <Specimen caption="Plain"><div style={{ width: 160 }}><WeekCard thumb={thumb("accent-soft-2")} meta="10:00" title="Last week for a free winter check" href="#/moments-kit" /></div></Specimen>
        <Specimen caption="Waiting for a person"><div style={{ width: 160 }}><WeekCard waiting thumb={thumb("accent-soft")} meta="Waiting, 09:00" title="Bay of the week: the trade counter" href="#/moments-kit" /></div></Specimen>
        <Specimen caption="A gap in a series"><div style={{ width: 160 }}><WeekCard ghost meta={<><Icon name="plus" size={12} />Bay of the week</>} title="Week 5 has no post" onClick={() => {}} /></div></Specimen>
      </div>
    </Section>
    <Section title="Live feed" lede="A small card of the latest entries, newest first. Over a canvas it floats at the top left; in the flow it sits where it is put. An entry that arrives later slides in on the wash.">
      <div className="sr-grid">
        <Specimen caption="In the flow">{feed}</Specimen>
        <Specimen caption="Floating over a canvas">
          <div style={{ position: "relative", height: 260, borderRadius: 12, background: "var(--fx-surface-2)" }}>
            <LiveFeed floating line="people moving through" entries={[{ id: "1", at: "08:19", who: "Nina Hale", what: "opened Email 1" }, { id: "2", at: "08:16", who: "Vic Royce", what: "joined, got Email 1" }]} />
          </div>
        </Specimen>
      </div>
    </Section>
  </Page>;
}
