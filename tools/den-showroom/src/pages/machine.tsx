import { Card } from "@brand/react/controls";
import { MachineLine } from "@brand/react/MachineLine";
import { Page, Section, Specimen } from "../kit";
import type { PageProps } from "./index";

const Sparkles = () => (
  <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" />
    <path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" />
  </svg>
);

function Places() {
  return (
    <div className="sr-stack">
      <Card>
        <div className="sr-stack" style={{ padding: 16 }}>
          <p style={{ margin: 0, fontSize: 18 }}>Halcyon is ready to move to per-site pricing if the contract guarantees UK hosting.</p>
          <MachineLine when="yesterday 11:33" dateTime="2026-11-01T11:33">
            Arctic, from the 26 transcript turns
          </MachineLine>
          <a className="sr-link sr-end" href="#/machine">
            Show the transcript
          </a>
        </div>
      </Card>
      <div className="sr-row">
        <MachineLine compact by="Machine flagged" icon={<Sparkles />} when="10:19" />
        <a className="sr-link" href="#/machine">
          Review 3 of 132 as spam
        </a>
      </div>
      <div className="fx-table-wrap">
        <table className="fx-table">
          <thead>
            <tr>
              <th>Response</th>
              <th>Received</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <div className="sr-stack" style={{ gap: 6, padding: "8px 0" }}>
                  <span>"Win a free cruise, click here"</span>
                  <MachineLine compact by="Machine flagged" icon={<Sparkles />} when="10:19" />
                </div>
              </td>
              <td className="fx-num">10:18</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function MachinePage(_: PageProps) {
  return (
    <Page
      title="Machine line"
      lede="Each machine-generated result names who produced it, what it used and when. These examples show full descriptions and compact labels beside their results."
    >
      <Section title="In its places" lede="Under an insight, beside the link where it acts, and in a table row. The owner ruled the dots out on 2 Nov 2026: the line has no dotted rule.">
        <Specimen caption="The machine line">
          <Places />
        </Specimen>
      </Section>
      <Section title="The parts">
        <div className="sr-grid">
          <Specimen caption="Full line">
            <MachineLine when="yesterday 11:33">Arctic, from the 26 transcript turns, not yet reviewed</MachineLine>
          </Specimen>
          <Specimen caption="Compact">
            <MachineLine compact by="Culpeo agent" when="2 min ago" />
          </Specimen>
          <Specimen caption="Who only">
            <MachineLine by="Machine generated" />
          </Specimen>
        </div>
      </Section>
    </Page>
  );
}
