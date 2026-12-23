import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card } from "@/packages/brand/react/controls";
import { PartsBar } from "@/packages/brand/react/Charts";
import { figure } from "@/lib/audience/words";
import { CONDITION_WORDS } from "@/lib/design/conditions";
import type { WhoSees } from "@/lib/design/conditions-server";
import "./emails.css";

/** Matches now: each person is read again when the send starts. */
export function WhoSeesWhatCard({ conditions, words }: { conditions: readonly WhoSees[]; words: Readonly<Record<string, string>> }) {
  if (!conditions.length) return null;
  return (
    <Card>
      <CardHeader title="Who sees what" subtitle={`As of now. ${CONDITION_WORDS.decided}`} ruled />
      <CardBody>
        <ul className="growth-who-sees">
          {conditions.map((c) => (
            <li key={c.id} className="growth-stack-tight">
              <strong>
                {c.name}: {figure(c.matching)} of the {figure(c.receive)} who will receive it
              </strong>
              {words[c.id] ? <span className="growth-muted">{words[c.id]}</span> : null}
              <PartsBar
                label={`${c.name}: who matches`}
                width={320}
                size="sm"
                tableView="hidden"
                parts={[
                  { label: `Match ${c.name}`, value: c.matching, series: 1 },
                  { label: "Everyone else", value: Math.max(0, c.receive - c.matching), tone: "neutral" },
                ]}
              />
            </li>
          ))}
        </ul>
      </CardBody>
    </Card>
  );
}
