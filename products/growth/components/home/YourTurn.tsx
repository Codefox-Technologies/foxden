"use client";

import NextLink from "next/link";
import type { ReactNode } from "react";
import { buttonClass } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { folded, useHeld } from "@/components/review/held";

export interface TurnAsk {
  id: string;
  href: string;
  title: string;
  /** "Post for Wednesday", "Email to 87 people". */
  what: ReactNode;
  who: ReactNode;
  preview: ReactNode;
}

/** The ask that would miss its time first. `after` is what stands here once nothing is left to release. */
export function YourTurn({ asks, total, ids, after }: { asks: readonly TurnAsk[]; total: number; ids: readonly string[]; after: ReactNode }) {
  const { held, folding } = useHeld();
  const left = total - ids.filter((id) => held.has(id)).length;
  const ask = asks.find((a) => !held.has(a.id) || a.id === folding);
  if (!ask) return left > 0 ? <TurnMore left={left} /> : after;
  return (
    <section className="growth-turn" aria-labelledby="home-turn">
      <header className="growth-turn-head">
        <h2 id="home-turn">Your turn</h2>
        {left > 1 ? <a href="#waiting">{left.toLocaleString("en-GB")} waiting</a> : null}
      </header>
      <div className="growth-turn-ask" key={ask.id} data-leaving={ask.id === folding || undefined} onAnimationEnd={() => ask.id === folding && folded(ask.id)}>
        <div className="growth-turn-words">
          <h3>{ask.title}</h3>
          <p className="growth-turn-what">{ask.what}</p>
          <p className="growth-turn-who">{ask.who}</p>
        </div>
        <NextLink className={`${buttonClass({ variant: "primary" })} growth-turn-go`} href={ask.href} scroll={false}>
          Review <span className="fx-sr-only">{ask.title}</span>
          <Icon name="arrow-right" size={16} />
        </NextLink>
        <NextLink className="growth-turn-preview" href={ask.href} scroll={false} tabIndex={-1} aria-hidden="true">
          {ask.preview}
        </NextLink>
      </div>
    </section>
  );
}

/** The asks drawn here are done and the page has not been read again yet: the rest are in the list below. */
function TurnMore({ left }: { left: number }) {
  return (
    <section className="growth-turn" aria-labelledby="home-turn">
      <header className="growth-turn-head">
        <h2 id="home-turn">Your turn</h2>
      </header>
      <a className={buttonClass({ variant: "primary" })} href="#waiting">
        See the other {left.toLocaleString("en-GB")}
      </a>
    </section>
  );
}
