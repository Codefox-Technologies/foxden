import NextLink from "next/link";
import type { ReactNode } from "react";
import { Avatar } from "@/packages/brand/react/Avatar";
import { buttonClass } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { HAND_ANCHOR } from "@/lib/outward/words";
import { YourTurn } from "./YourTurn";
import type { HomeData } from "./load";

function TurnCard({ title, words, href, go, aside, preview }: { title: string; words?: ReactNode; href: string; go: string; aside?: ReactNode; preview?: ReactNode }) {
  return (
    <section className="growth-turn" aria-labelledby="home-turn">
      <header className="growth-turn-head">
        <h2 id="home-turn">Your turn</h2>
        {aside}
      </header>
      <div className="growth-turn-ask">
        <div className="growth-turn-words">
          <h3>{title}</h3>
          {words ? <p className="growth-turn-who">{words}</p> : null}
        </div>
        <NextLink className={`${buttonClass({ variant: "primary" })} growth-turn-go`} href={href}>
          {go}
          <Icon name="arrow-right" size={16} />
        </NextLink>
        {preview ? <div className="growth-turn-preview">{preview}</div> : null}
      </div>
    </section>
  );
}

/** In order: someone waiting for an answer, an ask to release, a post due by hand. */
export function Turn({ home }: { home: HomeData }) {
  const { person, turnIds, hand } = home;
  if (person)
    return (
      <TurnCard
        title={person.title}
        words={
          <>
            <Avatar name={person.who} size="xs" />
            <span>
              Wrote <LocalTime at={person.since} format="relative" />
            </span>
          </>
        }
        href={person.href}
        go="Answer"
        aside={turnIds.length ? <a href="#waiting">{turnIds.length.toLocaleString("en-GB")} waiting for your yes</a> : null}
        preview={person.words ? <span className="growth-turn-post"><span>{person.words}</span></span> : null}
      />
    );
  const due = hand[0];
  return (
    <YourTurn
      asks={home.asks}
      total={turnIds.length}
      ids={turnIds}
      after={due ? <TurnCard title={`Post “${due.title}” by hand`} href={due.href} go="Copy it and post" preview={<span className="growth-turn-post"><span>{due.detail || due.title}</span></span>} /> : null}
    />
  );
}

export function AlsoWaiting({ home }: { home: HomeData }) {
  // The card says one of them itself.
  const others = home.answers - (home.person ? 1 : 0);
  const byHandOnCard = !home.person && !home.turnIds.length ? 1 : 0;
  const links = [
    others > 0 ? { href: "/inbox", n: others, words: home.person ? "more to answer" : "to answer" } : null,
    home.hand.length > byHandOnCard ? { href: `#${home.listed.length > home.hand.length ? HAND_ANCHOR : "waiting"}`, n: home.hand.length, words: "to post by hand" } : null,
    home.drafts ? { href: "/studio", n: home.drafts, words: home.drafts === 1 ? "draft ready" : "drafts ready" } : null,
  ].filter((l) => l !== null);
  if (!links.length) return null;
  return (
    <ul className="growth-also">
      {links.map((l) => (
        <li key={l.words}>
          <NextLink href={l.href}>
            <b>{l.n.toLocaleString("en-GB")}</b> {l.words}
          </NextLink>
        </li>
      ))}
    </ul>
  );
}
