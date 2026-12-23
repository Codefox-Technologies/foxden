import NextLink from "next/link";
import type { ReactNode } from "react";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { STATE_WORDS, type GrowthState } from "./StateMark";

export interface SeriesSlot {
  /** The week's date. */
  key: string;
  /** The state's words are added after it. */
  label: string;
  /** A gap has none. */
  state?: GrowthState;
  image?: { src: string };
  gap?: boolean;
  href?: string;
  onClick?: () => void;
}

export interface SeriesStripProps {
  name: string;
  cadence?: string;
  slots: readonly SeriesSlot[];
  action?: ReactNode;
}

function Tile({ slot }: { slot: SeriesSlot }) {
  const said = slot.gap ? `${slot.label}: no post yet` : `${slot.label}: ${STATE_WORDS[slot.state ?? "draft"].toLowerCase()}`;
  const inner = slot.gap ? <Icon name="plus" size={12} aria-hidden="true" /> : slot.image ? <img src={slot.image.src} alt="" loading="lazy" /> : null;
  const props = { className: "growth-series-slot", "data-state": slot.gap ? "gap" : slot.state, title: said, "aria-label": said };
  if (slot.href) return <NextLink href={slot.href} {...props}>{inner}</NextLink>;
  return <button type="button" onClick={slot.onClick} {...props}>{inner}</button>;
}

export function SeriesStrip({ name, cadence, slots, action }: SeriesStripProps) {
  return (
    <div className="growth-series" role="group" aria-label={name}>
      <span className="growth-series-head">
        <b>{name}</b>
        {cadence ? <span>{cadence}</span> : null}
      </span>
      <span className="growth-series-slots">
        {slots.map((s) => <Tile key={s.key} slot={s} />)}
      </span>
      {action}
    </div>
  );
}

export function SeriesDraftPill({ children, href, onClick, icon = "sparkles" }: { children: ReactNode; href?: string; onClick?: () => void; icon?: IconName }) {
  const inner = <><Icon name={icon} size={14} aria-hidden="true" />{children}</>;
  if (href) return <NextLink href={href} className="growth-series-pill">{inner}</NextLink>;
  return <button type="button" className="growth-series-pill" onClick={onClick}>{inner}</button>;
}
