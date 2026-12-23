import NextLink from "next/link";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { buttonClass, Card } from "@/packages/brand/react/controls";
import { STARTER_WORDS, starterDefinition, type SequenceStarter } from "@/lib/outbound/starters";
import { stepDays } from "@/lib/outbound/definition";
import { stepMark, stepTitle } from "./flow";

/** Warm follow-up is offered on its own, for a journey's step. */
export const NEW_STARTERS: readonly SequenceStarter[] = ["new_site_openings", "after_demo_request", "lost_deals", "after_event"];

export function StarterPath({ starter }: { starter: SequenceStarter }) {
  const def = starterDefinition(starter, []);
  const days = stepDays(def);
  return (
    <ol className="growth-starter-steps" aria-label={`${STARTER_WORDS[starter].name}, step by step`}>
      {def.steps.map((s, i) => (
        <li key={s.id}>
          <span className="growth-starter-day">{`Day ${days[i]}`}</span>
          <span className="growth-starter-mark">{stepMark(s.kind)}</span>
          <span>{stepTitle(s)}</span>
        </li>
      ))}
    </ol>
  );
}

export function StarterTiles({ starters = NEW_STARTERS }: { starters?: readonly SequenceStarter[] }) {
  return (
    <ul className="growth-journey-starters" aria-label="Start a sequence from">
      {starters.map((id, i) => (
        <li key={id}>
          <Card className="growth-journey-starter">
            <CardHeader title={STARTER_WORDS[id].name} subtitle={STARTER_WORDS[id].line} ruled />
            <CardBody>
              <div className="growth-stack">
                <StarterPath starter={id} />
                <span>
                  <NextLink className={buttonClass({ variant: i === 0 ? "primary" : "secondary", size: "sm" })} href={`/outreach?new=1&starter=${id}`}>
                    Start from this
                  </NextLink>
                </span>
              </div>
            </CardBody>
          </Card>
        </li>
      ))}
    </ul>
  );
}
