import { useMemo, useState } from "react";
import { figurePressed, pressFigure } from "@brand/react/den-v9";
import { FilterMenu } from "@brand/react/Filter";
import { Figure, FiguresBand, Tiles } from "@brand/react/Figures";
import { Chip } from "@brand/react/controls";
import { SearchInput } from "@brand/react/inputs";
import { StatTile } from "@brand/react/feedback";
import { ToolbarBand } from "@brand/react/ToolbarBand";
import { Page, Section, States } from "../kit";
import type { PageProps } from "./index";

const DOCS = [
  { name: "Mutual NDA, Lumenworks", state: "Completed" },
  { name: "Data Processing Addendum, Harbor Freight", state: "Out for signature" },
  { name: "Reseller Addendum", state: "Declined" },
  { name: "Statement of work, Q4", state: "Out for signature" },
  { name: "Master services agreement", state: "Completed" },
  { name: "Order form, Northwind", state: "Draft" },
];
const STATES = ["Out for signature", "Completed", "Declined", "Draft"];
const TONE: Record<string, "success" | "danger" | "info" | "quiet"> = { Completed: "success", Declined: "danger", "Out for signature": "info", Draft: "quiet" };

export function FiguresPage(_: PageProps) {
  const [values, setValues] = useState<Record<string, string>>({ state: "" });
  const shown = useMemo(() => DOCS.filter((d) => !values.state || d.state === values.state), [values]);
  const count = (s: string) => DOCS.filter((d) => d.state === s).length;
  const fig = (value: string) => ({ pressed: figurePressed(values, "state", value), onPress: () => setValues(pressFigure(values, "state", value)) });

  return (
    <Page
      title="Figures band"
      lede="Select a status figure to filter the documents below. The figure and Filter menu stay in sync; select it again to clear the filter. Other figures show totals without filtering."
    >
      <Section title="Live, on a collection" lede="Corsac's documents: the band, then the toolbar band and the list. Use the figures, the Filter menu or its token; they are one filter.">
        <FiguresBand label="Documents at a glance">
          <Figure name="Out for signature" value={count("Out for signature")} unit="documents" detail="1 of 4 signatures in" {...fig("Out for signature")} />
          <Figure name="Completed" value={count("Completed")} detail="Sealed, certificate attached" {...fig("Completed")} />
          <Figure name="Signatures this week" value={5} detail="Since Monday" />
          <Figure name="Declined" value={count("Declined")} detail="Reseller Addendum, by Priya" tone="urgent" {...fig("Declined")} />
        </FiguresBand>
        <div className="fx-table-wrap">
          <ToolbarBand label="Find documents">
            <SearchInput className="fx-toolbar-grow" placeholder="Search documents" aria-label="Search documents" />
            <FilterMenu
              facets={[{ name: "state", label: "State", options: STATES.map((s) => ({ value: s, label: s, hint: String(count(s)) })) }]}
              value={values}
              onValueChange={setValues}
            />
            <span className="fx-toolbar-note">{shown.length} of {DOCS.length} documents</span>
          </ToolbarBand>
          <table className="fx-table">
            <thead>
              <tr>
                <th>Document</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((d) => (
                <tr key={d.name}>
                  <td>{d.name}</td>
                  <td>
                    <Chip tone={TONE[d.state]}>{d.state}</Chip>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Every state, forced" lede="Each cell is the real Figure with the stylesheet's own state rule forced on it. Focus must show in every column: rest, pressed, urgent. A pressed figure takes the selection's look whatever its tone; its figure keeps its tone.">
        <States
          columns={[
            { label: "Rest" },
            { label: "Hover", force: "hover" },
            { label: "Focus", force: "focus" },
            { label: "Pressed (filter holds)", props: { pressed: true } },
            { label: "Pressed and focus", force: "focus", props: { pressed: true } },
          ]}
          rows={[
            { name: "Plain filter figure", render: (p) => <div className="fx-figures"><Figure name="Out for signature" value={2} unit="documents" detail="1 of 4 signatures in" onPress={() => {}} {...p} /></div> },
            { name: "Attention", render: (p) => <div className="fx-figures"><Figure name="Needs a look" value={3} unit="forms" detail="Past their review date" tone="attention" onPress={() => {}} {...p} /></div> },
            { name: "Urgent", render: (p) => <div className="fx-figures"><Figure name="Declined" value={1} detail="Reseller Addendum" tone="urgent" onPress={() => {}} {...p} /></div> },
            { name: "Plain, not a filter", render: (p) => (p.pressed ? <span className="fx-hint">Not a button</span> : <div className="fx-figures"><Figure name="Signatures this week" value={5} detail="Since Monday" /></div>) },
            { name: "Past (no hairline)", render: (p) => (p.pressed ? <span className="fx-hint">Not a button</span> : <div className="fx-figures"><Figure name="Not admitted" value={1} detail="Vendor demo, Sun 11 Oct" tone="past" /></div>) },
          ]}
        />
      </Section>
    </Page>
  );
}

export function TilesPage(_: PageProps) {
  return (
    <Page
      title="Tiles"
      lede="Summary tiles show counts, what they mean and what needs attention. Follow a tile to the relevant work. These examples include overdue replies, unassigned conversations and past events."
    >
      <Section title="An overview's summary">
        <Tiles label="Conversations at a glance">
          <Figure lead name="Open conversations" value={12} unit="not resolved" detail="7 with people, 2 with the agent, 3 unassigned" href="/tiles" />
          <Figure name="Unassigned" value={3} detail="Nobody is holding these, longest first" tone="attention" act href="/tiles" />
          <Figure name="Reply overdue" value={2} unit="past 1 hour" detail="None past the 4 hour breach yet" tone="attention" href="/tiles" />
          <Figure
            name="Past close or gone cold"
            parts={[
              { value: 2, unit: "past close", tone: "urgent" },
              { value: 2, unit: "gone cold", tone: "attention" },
            ]}
            detail="Past their close date, or quiet for 21 days"
            tone="urgent"
            href="/tiles"
          />
        </Tiles>
      </Section>
      <Section title="In a strip" lede="The same tones as strip cells: attention a 1px topaz edge; a past failure the ruby figure and icon, no hairline.">
        <FiguresBand label="Meetings at a glance">
          <Figure name="Notetaker joins" value={5} unit="of 6 upcoming" detail="This week" />
          <Figure name="Needs a look" value={3} unit="forms" detail="Past their review date" tone="attention" />
          <Figure name="Recorded" value={9} unit="so far" detail="This week" />
          <Figure name="Not admitted" value={1} detail="Vendor demo, Sun 11 Oct: nobody let it in" tone="past" />
        </FiguresBand>
      </Section>
      <Section title="Every state, forced" lede="Link tiles lift on hover; the focus ring sits outside the card, over every tone.">
        <States
          columns={[
            { label: "Rest" },
            { label: "Hover", force: "hover" },
            { label: "Focus", force: "focus" },
            { label: "Pressed", force: "hover pressed" },
          ]}
          rows={[
            { name: "Plain link tile", render: () => <div className="fx-tiles"><Figure name="Recorded" value={9} unit="so far" detail="This week" href="/tiles" /></div> },
            { name: "Attention", render: () => <div className="fx-tiles"><Figure name="Reply overdue" value={2} unit="past 1 hour" detail="None past 4 hours" tone="attention" href="/tiles" /></div> },
            { name: "Attention, beside its action", render: () => <div className="fx-tiles"><Figure name="Unassigned" value={3} detail="Longest first" tone="attention" act href="/tiles" /></div> },
            { name: "Urgent", render: () => <div className="fx-tiles"><Figure name="Declined" value={1} detail="Needs your reply" tone="urgent" href="/tiles" /></div> },
          ]}
        />
      </Section>
      <Section title="StatTile, the existing tile, under v9" lede="Existing StatTile cards share the figure style under v9. New screens use Figure for summaries, links and status filters.">
        <div className="fx-stat-grid">
          <StatTile label="Open deals" value="24" hint="Across 5 stages" />
          <StatTile label="Won this quarter" value="£84k" tone="success" hint="8 deals" />
          <StatTile label="Going quiet" value="3" tone="warning" hint="No touch in 21 days" />
          <StatTile label="Past close" value="2" tone="danger" hint="Close date has passed" href="/tiles" />
        </div>
      </Section>
    </Page>
  );
}
