"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { askerOf, ReleaseCard } from "@/components/review/ReleaseCard";
import { RELEASE_SAYS } from "@/lib/outward/release-words";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

export interface FormAskView {
  askedBy: { name: string; agent: boolean } | null;
  askedAt: string;
  note: string | null;
}

/**
 * It takes no sign-ups until a person turns it on, bound to the form as this page drew it. Sent back, it
 * stays switched off, and a person may still turn it on here.
 */
export function FormSwitchedOff({ ask, decide, turnOn, sendBack, reasonMax, blocked }: { blocked?: string | null; ask: FormAskView | null; decide: boolean; turnOn: () => Promise<ActionState>; sendBack: Run | null; reasonMax: number }) {
  return (
    <ReleaseCard
      {...(ask ? askerOf(ask) : {})}
      asks={ask ? "take sign-ups on this form it made" : undefined}
      title={ask ? undefined : "Switched off"}
      release={
        decide
          ? {
              says: RELEASE_SAYS.formOn,
              blocked,
              release: { shape: "bare", act: turnOn },
              failWords: "Not turned on",
              sendBack: ask && sendBack ? { shape: "form", act: sendBack, fields: {} } : null,
              reasonMax,
              stays: "The form stays switched off.",
            }
          : null
      }
    >
      <p className="growth-muted">{ask ? "It takes no sign-ups until a person turns it on." : "The ask was sent back. It takes no sign-ups until a person turns it on here."}</p>
    </ReleaseCard>
  );
}
