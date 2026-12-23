"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { RadioCards } from "@/packages/brand/react/Choice";
import { ReleaseCard as SharedReleaseCard } from "@/components/review/ReleaseCard";
import { RELEASE_SAYS } from "@/lib/outward/release-words";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * Release is bound to the fingerprint and the number the page drew. Both answers are a person's acts: no
 * tool does either.
 */
export function ReleaseCard({
  kind,
  askedBy,
  agent,
  askedAt,
  note,
  summary,
  fingerprint,
  entrants,
  positions,
  changes,
  effects = [],
  languages = [],
  blocked,
  manage,
  managerWords,
  reasonMax,
  release,
  sendBack,
}: {
  kind: "start" | "publish";
  askedBy: string | null;
  agent: boolean;
  askedAt: string | null;
  note: string | null;
  summary: string;
  fingerprint: string;
  entrants: number | null;
  positions: { move: number; stay: number } | null;
  changes: number;
  /** What it does beyond sending email, said with what Release does. */
  effects?: readonly string[];
  /** Each email step whose ready translations go live with it, said in what the release says. */
  languages?: readonly string[];
  blocked: string | null;
  manage: boolean;
  managerWords: string;
  reasonMax: number;
  release: Run;
  sendBack: Run;
}) {
  const [move, setMove] = useState("true");
  const moves = kind === "publish" && positions !== null && positions.move + positions.stay > 0;
  const fields: Record<string, string> = { fingerprint, move };
  if (entrants !== null) fields.entrants = String(entrants);
  return (
    <SharedReleaseCard
      title={manage ? (kind === "start" ? "Start it" : "Publish its change") : undefined}
      asks={kind === "start" ? "start it" : "publish its change"}
      by={{ name: askedBy, agent }}
      at={askedAt}
      release={
        manage
          ? {
              says: RELEASE_SAYS.journey({ cohort: entrants, positions, changes, effects, languages, move: move === "true" }),
              blocked,
              release: { shape: "form", act: release, fields },
              sendBack: { shape: "form", act: sendBack, fields: {} },
              reasonMax,
              stays: kind === "start" ? "It does not start: it is a draft again." : "The live journey runs on as it is: the change is a draft again.",
            }
          : null
      }
      waitingFor={`${summary} ${managerWords} releases it.`}
    >
          {note ? <p className="growth-jn-ask-note">“{note}”</p> : null}
          {!manage && blocked ? <p className="growth-muted">{blocked}</p> : null}
          {manage && moves && positions ? (
            <RadioCards
              legend="The people in it"
              value={move}
              onValueChange={(v) => setMove(v === "false" ? "false" : "true")}
              options={[
                { value: "true", label: "Move people to the new path where they can", description: `${positions.move} move, ${positions.stay} finish where they started.` },
                { value: "false", label: "Keep everyone on the version they started" },
              ]}
            />
          ) : null}
    </SharedReleaseCard>
  );
}
