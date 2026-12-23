import { Fragment, type ReactNode } from "react";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import type { WaitingItem } from "@/lib/outward/types";
import { When } from "./When";

const lower = (s: string) => `${s.charAt(0).toLowerCase()}${s.slice(1)}`;

export function ReviewBody({ item, asks, title, when, facts, thing, extra }: {
  item: WaitingItem;
  /** The sentence after the asker's name; the ask's own words when absent. */
  asks?: ReactNode;
  title?: string;
  when?: ReactNode;
  /** Under the time, as list items; where it goes when absent. */
  facts?: ReactNode;
  thing: ReactNode;
  extra?: ReactNode;
}) {
  const agent = !item.askedBy || item.askedBy.agent;
  return (
    <div className="growth-review">
      <div className="growth-review-brief">
        <p className="growth-review-kicker">
          <span className="growth-who" aria-hidden="true">
            <Icon name={item.heldBy ? "clock" : agent ? "sparkles" : "user-round"} size={12} />
          </span>
          {item.heldBy ? (
            <span>
              <b>{`${item.heldBy.charAt(0).toUpperCase()}${item.heldBy.slice(1)}`}</b> {asks ?? "holds them"}
            </span>
          ) : (
            <span>
              <b>{item.askedBy?.name ?? "An agent"}</b> {asks ?? <>asks to {lower(item.asks)}</>}
            </span>
          )}
          <span className="growth-review-ago">
            <LocalTime at={item.askedAt} format="relative" />
          </span>
        </p>
        <h3 className="growth-review-title">{title ?? item.title}</h3>
        <ul className="growth-review-facts">
          <li>
            <Icon name="clock" size={14} />
            {when ?? (item.askedFor ? <When at={item.askedFor} /> : item.heldBy ? "As soon as you let them in" : "As soon as you release it")}
          </li>
          {facts ?? (
            <li>
              <Icon name={item.kind === "campaign" ? "users" : "globe"} size={14} />
              {item.where}
            </li>
          )}
        </ul>
        {item.note ? <p className="growth-release-note">“{item.note}”</p> : null}
      </div>
      <div className="growth-review-thing">{thing}</div>
      {extra ? <div className="growth-review-settings">{extra}</div> : null}
    </div>
  );
}

export interface ReviewPart {
  label: string;
  /** Where two parts share a label. */
  key?: string;
  /** What it says now; absent where the ask does not change it. */
  was?: string | null;
  now: string;
  picture?: string | null;
}

/** A part with nothing in it is still said: the release is bound to its being empty. */
const said = (words: string) => (!words || words === "(none)" ? <span className="growth-review-none">{words || "Nothing"}</span> : words);

export function ReviewParts({ groups }: { groups: ReadonlyArray<{ title?: string; rows: readonly ReviewPart[] }> }) {
  return (
    <div className="growth-review-parts">
      {groups
        .filter((g) => g.rows.length > 0)
        .map((g, i) => (
          <Fragment key={g.title ?? i}>
            {g.title ? <h4 className="growth-review-parts-title">{g.title}</h4> : null}
            <dl className="growth-review-change-list">
              {g.rows.map((p) => (
                <div key={p.key ?? p.label}>
                  <dt>{p.label}</dt>
                  <dd>
                    {p.was != null ? (
                      <>
                        <span className="growth-review-was">{p.was || "Nothing"}</span>
                        <Icon name="arrow-right" size={14} />
                      </>
                    ) : null}
                    <span className="growth-review-now">{said(p.now)}</span>
                    {p.picture ? <img className="growth-release-picture" src={p.picture} alt="" /> : null}
                  </dd>
                </div>
              ))}
            </dl>
          </Fragment>
        ))}
    </div>
  );
}

/**
 * Nothing in it takes a press, so its button is drawn as an outline: the only filled button in the
 * drawer is Release.
 */
export function VisitorPreview({ title, children }: { title: string; children: ReactNode }) {
  return (
    <figure className="growth-review-preview">
      <figcaption>
        <Icon name="eye" size={14} /> Preview, as visitors will see it
      </figcaption>
      <div className="growth-review-form" aria-label={`${title}, as visitors would see it`} inert>
        {children}
      </div>
    </figure>
  );
}
