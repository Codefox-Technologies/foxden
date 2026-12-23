import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card } from "@/packages/brand/react/controls";
import { PartsBar } from "@/packages/brand/react/Charts";
import { figure } from "@/lib/audience/words";
import type { WhoSaw } from "@/lib/campaigns/results";
import "./emails.css";

/** Decided when the send started and kept on each reader's row. */
export function WhoSawWhatCard({ rows }: { rows: readonly WhoSaw[] }) {
  if (!rows.length) return null;
  return (
    <Card>
      <CardHeader title="Who saw what" subtitle="Decided for each person when the send started." ruled />
      <CardBody>
        <ul className="growth-who-sees">
          {rows.map((w) => (
            <li key={w.id} className="growth-stack-tight">
              <strong>
                {w.name}: {figure(w.matched)} saw what shows to {w.name}; {figure(w.other)} saw what shows to everyone else.
              </strong>
              <PartsBar
                label={`${w.name}: who saw what`}
                width={320}
                size="sm"
                tableView="hidden"
                parts={[
                  { label: w.name, value: w.matched, series: 1 },
                  { label: "Everyone else", value: w.other, tone: "neutral" },
                ]}
              />
            </li>
          ))}
        </ul>
      </CardBody>
    </Card>
  );
}
