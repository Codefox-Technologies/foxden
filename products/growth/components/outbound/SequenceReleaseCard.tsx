"use client";

import type { ReactNode } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ReleaseCard } from "@/components/review/ReleaseCard";
import { RELEASE_WORDS } from "@/lib/outbound/words";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * Bound to the version print the page drew: a save since makes it stale. Both answers are a person's
 * acts.
 */
export function SequenceReleaseCard({
  kind,
  askedBy,
  agent,
  askedAt,
  note,
  shown,
  fingerprint,
  settings,
  blocked,
  manage,
  release,
  sendBack,
}: {
  kind: "start" | "publish";
  askedBy: string | null;
  agent: boolean;
  askedAt: string | null;
  note: string | null;
  /** The words the release is bound to. */
  shown: ReactNode;
  fingerprint: string;
  /** The daily limit and rule entries `shown` drew: the release is bound to them too. */
  settings: { dailyNew: number; ruleEntries: boolean };
  blocked: string | null;
  manage: boolean;
  release: Run;
  sendBack: Run;
}) {
  return (
    <ReleaseCard
      asks={kind === "start" ? "start it" : "publish its change"}
      by={{ name: askedBy, agent }}
      at={askedAt}
      note={note}
      release={
        manage
          ? {
              says: RELEASE_WORDS.says(kind),
              blocked,
              release: { shape: "form", act: release, fields: { fingerprint, dailyNew: String(settings.dailyNew), ruleEntries: settings.ruleEntries ? "1" : "0" } },
              sendBack: { shape: "form", act: sendBack, fields: {} },
              reasonMax: 500,
              stays: kind === "start" ? "It does not start: it is a draft again." : "The live sequence runs on as it is: the change is a draft again.",
            }
          : null
      }
      waitingFor={`${RELEASE_WORDS.whoDecides}: they let it go, or send it back with a reason. Nothing goes before then.`}
    >
      <p className="growth-muted">{RELEASE_WORDS.subtitle}</p>
      {shown}
    </ReleaseCard>
  );
}
