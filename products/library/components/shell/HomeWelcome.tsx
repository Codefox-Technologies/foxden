"use client";

import { useEffect, useState, type ReactNode } from "react";
import { readChoice, writeChoice } from "@/packages/brand/react/storage";
import { Button } from "@/packages/brand/react/controls";

const KEY = "library:home-welcome";

/** One first step: what to do, why, the one control that does it, and whether it is already true of this person. */
export interface WelcomeStep {
  done: boolean;
  title: string;
  /** What it is called once done. */
  doneTitle: string;
  text: string;
  action?: ReactNode;
}

/**
 * A person's first visits to Home (owner: nothing said what Library is or what to do first;: a
 * step that says "open a space and press New page" is a step that should have been a button): what Library is in a
 * sentence, then the first steps Home chose for this person, each with the control that does it right here and each
 * ticked once it is true of them. Home draws it only while a step is left, and the person may put it away sooner,
 * which this browser remembers.
 */
export function HomeWelcome({ steps }: { steps: WelcomeStep[] }) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => setHidden(readChoice(KEY, ["hidden"]) === "hidden"), []);
  if (hidden) return null;
  const left = steps.filter((s) => !s.done).length;
  return (
    <section className="fx-card lib-welcome" aria-labelledby="home-welcome">
      <div className="lib-welcome-head">
        <div>
          <h2 id="home-welcome">Welcome to Vulpes Library</h2>
          <p>Vulpes keeps what your team knows in one place: pages you write together, grouped into spaces, and found again by search.</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            writeChoice(KEY, "hidden");
            setHidden(true);
          }}
        >
          Hide this
        </Button>
      </div>
      <ol className="lib-welcome-steps" aria-label={`Getting started, ${left} of ${steps.length} left`}>
        {steps.map((s, i) => (
          <li key={s.title} data-done={s.done}>
            <span className="lib-welcome-mark" aria-hidden>{s.done ? "✓" : i + 1}</span>
            <div>
              <b>{s.done ? s.doneTitle : s.title}</b>
              {s.done && <span className="fx-sr-only"> (done)</span>}
              <p>{s.text}</p>
            </div>
            {!s.done && s.action}
          </li>
        ))}
      </ol>
    </section>
  );
}
