"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { countdownWords, msUntil } from "./countdown";
import { cx } from "./cx";

export { countdownWords } from "./countdown";

/**
 * The countdown ticks in the browser; the server prints it for `now`, so the first paint and hydration agree.
 * Under reduced motion nothing moves.
 */
export interface NextOutCardProps {
  /** What goes out: its title, on the card and in its accessible name. */
  title: string;
  /** When it goes out: a Date, an ISO string or epoch milliseconds. */
  at: Date | string | number;
  /** The time the server drew the page at, so its countdown matches the browser's first one; without it the countdown appears once mounted. */
  now?: Date | string | number;
  /** The picture behind the card (decorative); without one the card is the species' deep. */
  image?: { src: string; alt?: string };
  /** The pill's words; defaults to "Next out". */
  label?: string;
  /** The channels' marks, drawn top right (a product's network marks). */
  marks?: ReactNode;
  /** One line under the title: when and where ("Today, 09:00 · Bluesky, Mastodon"). */
  meta?: ReactNode;
  /** Where the card leads; a link when given. */
  href?: string;
  /** Called on a press when the card is a button (no `href`). */
  onClick?: () => void;
  /** The word before the countdown; defaults to "in". */
  inWord?: string;
  /** The countdown's word once it is due; defaults to "now". */
  nowWord?: string;
  /** Additional classes on the card. */
  className?: string;
}

/** The milliseconds left until `at`, ticking each second once mounted; from `now` before that. */
export function useCountdown(at: Date | string | number, now?: Date | string | number): number | null {
  const [left, setLeft] = useState<number | null>(now == null ? null : msUntil(at, now));
  useEffect(() => {
    const tick = () => setLeft(msUntil(at, Date.now()));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [at]);
  return left;
}

/** The next thing going out, as a photo card with a live countdown. */
export function NextOutCard({ title, at, now, image, label = "Next out", marks, meta, href, onClick, inWord = "in", nowWord = "now", className }: NextOutCardProps) {
  const left = useCountdown(at, now);
  const due = left != null && left <= 0;
  const body = (
    <>
      {image ? <img className="fx-next-img" src={image.src} alt={image.alt ?? ""} draggable={false} /> : null}
      <span className="fx-next-shade" aria-hidden="true" />
      <span className="fx-next-top">
        <span className="fx-next-pill"><i className="fx-next-live" aria-hidden="true" />{label}</span>
        {marks ? <span className="fx-next-marks">{marks}</span> : null}
      </span>
      <span className="fx-next-body">
        <span className="fx-next-count">
          {due ? null : <span className="fx-next-in">{inWord}</span>}
          <b className="fx-next-time">{left == null ? " " : countdownWords(left, { now: nowWord })}</b>
        </span>
        <span className="fx-next-title">{title}</span>
        {meta ? <span className="fx-next-meta">{meta}</span> : null}
      </span>
    </>
  );
  // The countdown is not a live region: a screen reader hears it when it reaches the card, not every second.
  const classes = cx("fx-next", !image && "fx-next-plain", className);
  return href ? (
    <Link href={href} className={classes}>{body}</Link>
  ) : (
    <button type="button" className={classes} onClick={onClick}>{body}</button>
  );
}
