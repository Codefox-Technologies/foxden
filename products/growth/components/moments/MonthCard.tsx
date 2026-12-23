import NextLink from "next/link";
import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { Icon } from "@/packages/brand/react/icons";
import { NetworkMarks, type Channel } from "./NetworkMarks";
import { StateShape, type GrowthState } from "./StateMark";

export type MonthCardKind = "photo" | "mail" | "words";

/** Leave out for the den's own. */
export interface MailBrand {
  /** A hex the company set. */
  accent?: string | null;
  /** A hex; the den's paper when not set. */
  paper?: string | null;
}

type Interactive = Omit<HTMLAttributes<HTMLElement>, "children" | "title" | "onClick"> & {
  /** A link. Leave out and pass `onClick` for a button. */
  href?: string;
  onClick?: () => void;
  draggable?: boolean;
};

export type MonthCardProps = Interactive & {
  title: string;
  state: GrowthState;
  /** Its time on that day, already in the person's clock ("09:00"). */
  time: string;
  channels: readonly Channel[];
  /** By default photo with an `image`, mail for email, else words. */
  kind?: MonthCardKind;
  image?: { src: string };
  /** The title by default. */
  subject?: string;
  series?: string;
  brand?: MailBrand;
  className?: string;
};

function Card({ href, onClick, className, style, children, ...rest }: Interactive & { className: string; style?: CSSProperties; children: ReactNode }) {
  if (href) {
    return <NextLink href={href} className={className} style={style} {...rest}>{children}</NextLink>;
  }
  return <button type="button" className={className} style={style} onClick={onClick} {...rest}>{children}</button>;
}

/** Past it, the rest are a count. */
const MARKS = 3;

const pillWords = (state: GrowthState, time: string) => (state === "waiting" ? `Waiting, ${time}` : state === "draft" ? `Draft, ${time}` : time);

export function MonthCard({ title, state, time, channels, kind, image, subject, series, brand, className, ...rest }: MonthCardProps) {
  const drawn: MonthCardKind = kind ?? (image ? "photo" : channels.includes("email") ? "mail" : "words");
  const style = drawn === "mail"
    ? ({ ...(brand?.accent ? { "--growth-mail-accent": brand.accent } : {}), ...(brand?.paper ? { "--growth-mail-paper": brand.paper } : {}) } as CSSProperties)
    : undefined;
  return (
    <Card {...rest} style={style} className={["growth-month-card", className].filter(Boolean).join(" ")} data-kind={drawn} data-state={state}>
      {drawn === "photo" && image ? (
        <img className="growth-month-card-img" src={image.src} alt="" loading="lazy" draggable={false} />
      ) : drawn === "mail" ? (
        <span className="growth-month-card-letter" aria-hidden="true"><i /><em /></span>
      ) : (
        <span className="growth-month-card-quote" aria-hidden="true">“</span>
      )}
      <span className="growth-month-card-top">
        <span className="growth-month-card-pill">
          <StateShape state={state} />
          <span>{pillWords(state, time)}</span>
        </span>
        <span className="growth-month-card-nets">
          <NetworkMarks channels={channels.length > MARKS + 1 ? channels.slice(0, MARKS) : channels} ringed size="sm" />
          {channels.length > MARKS + 1 ? <span className="growth-month-card-more">+{channels.length - MARKS}</span> : null}
        </span>
      </span>
      <span className="growth-month-card-foot">
        {series ? <span className="growth-month-card-series">{series}</span> : null}
        <span className="growth-month-card-title">{drawn === "mail" ? (subject ?? title) : title}</span>
      </span>
    </Card>
  );
}

export type MonthGhostCardProps = Interactive & {
  series: string;
  line: string;
  action: string;
};

export function MonthGhostCard({ series, line, action, ...rest }: MonthGhostCardProps) {
  return (
    <Card {...rest} className="growth-month-card-ghost">
      <span className="growth-month-card-ghost-series">{series}</span>
      <span className="growth-month-card-ghost-line">{line}</span>
      <span className="growth-month-card-ghost-act"><Icon name="plus" size={12} aria-hidden="true" />{action}</span>
    </Card>
  );
}
