import { NowRule, TimeAxis, WaitGauge, type AxisLane } from "@brand/react/Now";
import { markSize } from "@brand/react/time-axis";
import { Page, Section, Specimen } from "../kit";
import type { PageProps } from "./index";

const D = (iso: string) => Date.parse(iso);
const NOW = D("2026-10-15T11:42:00Z");
const SPAN = { start: D("2026-10-01T00:00:00Z"), end: D("2026-11-14T00:00:00Z") };
const LARGEST = 120;

/** Fennec's close-date runway, the example instrument: a lane per stage, a square per dated open deal, its area the deal's value. */
const LANES: AxisLane[] = [
  {
    id: "overdue",
    name: "Overdue",
    detail: "1 deal, £45k",
    marks: [{ at: D("2026-10-11T00:00:00Z"), label: "Verde Mobility", note: "4 days past", tone: "urgent", size: markSize(45, LARGEST) }],
  },
  {
    id: "soon",
    name: "Due within 7 days",
    detail: "1 deal, £30k",
    marks: [{ at: D("2026-10-16T00:00:00Z"), label: "Kestrel Health", note: "tomorrow", tone: "attention", size: markSize(30, LARGEST) }],
  },
  {
    id: "later",
    name: "Later",
    detail: "2 deals, £120k",
    marks: [
      { at: D("2026-10-30T00:00:00Z"), label: "Renewal", note: "before", open: true },
      { at: D("2026-11-04T00:00:00Z"), label: "Crescent Pay", note: "120k", size: markSize(120, LARGEST) },
    ],
  },
];

export function NowPage(_: PageProps) {
  return (
    <Page
      title="Now and the time axis"
      lede="See where today falls among deadlines and events. The time axis marks overdue and upcoming work; the small gauges show how long a reply has waited against its limits."
    >
      <Section title="Across a list">
        <Specimen caption="NowRule: the tag, a line of context, then the hairline to the end">
          <NowRule label="now 11:43">last event 11:43:36</NowRule>
        </Specimen>
      </Section>
      <Section title="An instrument on the axis" lede="Fennec's close-date runway, built on TimeAxis: a lane per bucket, a square per dated open deal, its area the deal's value; overdue in ruby, soon in amber with the topaz band along the axis, the past on the panel, and the one now line. With settle, every label sits beside its square, flips rather than cross the now line, and moves a row rather than shrink.">
        <Specimen caption="TimeAxis, worn as Fennec's runway" wide>
          <div style={{ overflowX: "auto" }}>
            <TimeAxis label="Close dates of open deals" span={SPAN} now={NOW} nowLabel="now · Thu 15 Oct 11:42" soonUntil={D("2026-10-22T00:00:00Z")} lanes={LANES} settle />
          </div>
        </Specimen>
      </Section>
      <Section title="A tick on a gauge" lede="Culpeo's wait gauge: the fill ends in the ink now tick; neutral, then amber past the 1 hour reply line, then ruby past the 4 hour breach.">
        <div className="sr-row">
          <WaitGauge elapsed={24} line={60} breach={240}>Waiting 24m</WaitGauge>
          <WaitGauge elapsed={115} line={60} breach={240}>Waiting 1h 55m</WaitGauge>
          <WaitGauge elapsed={270} line={60} breach={240}>Waiting 4h 30m</WaitGauge>
        </div>
      </Section>
    </Page>
  );
}
