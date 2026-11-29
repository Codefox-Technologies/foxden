import { Button } from "@brand/react/controls";
import { Figure, FiguresBand, Tiles } from "@brand/react/Figures";
import { NowRule } from "@brand/react/Now";
import { Page, Section, Specimen, States } from "../kit";
import type { PageProps } from "./index";

export function MarksPage(_: PageProps) {
  return (
    <Page title="One meaning per mark" lede="Each mark has one job; a mark used for a second job is a bug. Every specimen is the real component in the worn product.">
      <div className="sr-grid">
        <Specimen caption="Ink: text and now. Nothing else.">
          <NowRule label="now 11:43">last event 11:43:36</NowRule>
        </Specimen>
        <Specimen caption="Red: something the viewer can act on now (a white tile, one ruby hairline, a ruby figure and its icon)">
          <Tiles label="Urgent">
            <Figure name="Declined" value={1} detail="Needs your reply" tone="urgent" href="/marks" />
          </Tiles>
        </Specimen>
        <Specimen caption="Red, past and unactionable: the ruby figure and icon on white, no hairline">
          <FiguresBand label="Past">
            <Figure name="Not admitted" value={1} detail="Vendor demo, Sun 11 Oct" tone="past" />
          </FiguresBand>
        </Specimen>
        <Specimen caption="Gold: needs doing (a topaz edge, the figure in amber)">
          <Tiles label="Attention">
            <Figure name="Reply overdue" value={2} unit="past 1 hour" tone="attention" href="/marks" />
          </Tiles>
        </Specimen>
        <Specimen caption="Gold, washed only beside its action">
          <div className="sr-stack">
            <Tiles label="Attention beside its action">
              <Figure name="Unassigned" value={3} detail="Longest first" tone="attention" act href="/marks" />
            </Tiles>
            <Button size="sm">Pick up unassigned</Button>
          </div>
        </Specimen>
        <Specimen caption="Selection: the species and a 3px leading marker">
          <div className="sr-stack">
            <div className="fx-card fx-current" tabIndex={0} style={{ padding: 12 }}>
              Mutual NDA, Lumenworks (the open item)
            </div>
            <div className="fx-card" tabIndex={0} style={{ padding: 12 }}>
              Reseller Addendum
            </div>
          </div>
        </Specimen>
      </div>
      <Section title="Focus survives every state" lede="Forced on each control in each state: a selected item, a pressed filter figure, an urgent figure, a primary button. The leading marker stays visible and the outline is focus's alone.">
        <States
          columns={[
            { label: "Rest" },
            { label: "Focus", force: "focus" },
          ]}
          rows={[
            { name: "Selected item", render: () => <div className="fx-card fx-current" tabIndex={0} style={{ padding: 12 }}>Mutual NDA, Lumenworks</div> },
            { name: "Pressed filter figure", render: () => <div className="fx-figures"><Figure name="Completed" value={2} detail="Filter holds" pressed onPress={() => {}} /></div> },
            { name: "Urgent filter figure, pressed", render: () => <div className="fx-figures"><Figure name="Declined" value={1} detail="Filter holds" tone="urgent" pressed onPress={() => {}} /></div> },
            { name: "Urgent tile", render: () => <div className="fx-tiles"><Figure name="Declined" value={1} detail="Needs your reply" tone="urgent" href="/marks" /></div> },
            { name: "Primary", render: () => <Button variant="primary">Send for signature</Button> },
          ]}
        />
      </Section>
      <Section title="The primary: the species fill" lede="A soft lift in its own deep tone, and it presses in. The hard ink offset of v5 to v7 is gone.">
        <States rows={[{ name: "Primary", render: (p) => <Button variant="primary" {...p}>Send for signature</Button> }]} />
      </Section>
    </Page>
  );
}
