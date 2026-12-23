import { Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { removeFromJourneyAction } from "@/app/(app)/journeys/actions";
import { getDb } from "@/lib/db/client";
import { contactActions, listJourneyPeople } from "@/lib/journeys/people";
import { RemoveFromJourney } from "./RemoveFromJourney";

const TONE = { active: "accent", held: "warning", done: "success", left: "quiet" } as const;

export async function JourneysContactCard({ contactId }: { contactId: string }) {
  const [{ rows }, done] = await Promise.all([listJourneyPeople(getDb(), { contactId, limit: 50 }), contactActions(getDb(), contactId)]);
  if (!rows.length) return null;
  const shown = [...rows].sort((a, b) => b.enteredAt.getTime() - a.enteredAt.getTime());
  return (
    <section className="growth-stack">
      <SectionHead title="Journeys" />
        <List label="Journeys">
          {shown.map((p) => (
            <ListItem
              key={p.id}
              href={`/journeys/${p.journeyId}`}
              title={p.journey}
              sub={
                <>
                  {p.state === "active" && p.stepWords ? `Now at: ${p.stepWords}` : p.state === "left" ? p.exitWords : p.state === "held" ? "Past the daily limit, waiting for a person" : "Reached the end"}
                  {", entered "}
                  <LocalTime at={p.enteredAt} format="date" />
                  {p.round > 1 ? `, pass ${p.round}` : ""}
                </>
              }
              trail={
                <span className="growth-chips">
                  <Chip size="sm" tone={TONE[p.state]}>
                    {p.stateWords}
                  </Chip>
                  {p.goalMetAt ? (
                    <Chip size="sm" tone="success">
                      Reached the goal
                    </Chip>
                  ) : null}
                </span>
              }
            />
          ))}
        </List>
        {done.length ? (
          <List label="What journeys did">
            {done.map((d) => (
              <ListItem
                key={`${d.journeyId}:${d.stepId}:${d.at.toISOString()}`}
                href={`/journeys/${d.journeyId}?step=${d.stepId}`}
                title={d.words}
                sub={
                  <>
                    By {d.journey}, <LocalTime at={d.at} format="date" />
                  </>
                }
              />
            ))}
          </List>
        ) : null}
        {shown.some((p) => p.state === "active" && p.journeyState !== "archived") ? (
          <div className="growth-actions growth-journey-card-actions">
            {shown
              .filter((p) => p.state === "active" && p.journeyState !== "archived")
              .map((p) => (
                <RemoveFromJourney key={p.id} journeyId={p.journeyId} journey={p.journey} contactIds={[contactId]} remove={removeFromJourneyAction} />
              ))}
          </div>
        ) : null}
    </section>
  );
}
