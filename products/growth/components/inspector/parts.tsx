import type { ReactNode } from "react";
import "./inspector.css";
import { Icon, type IconName } from "@/packages/brand/react/icons";

export function InspectorHead({ icon, kicker, title, tone, aside }: { icon: IconName; kicker?: ReactNode; title: ReactNode; tone?: "accent" | "ink"; aside?: ReactNode }) {
  return (
    <div className="growth-ins-head">
      <span className="growth-ins-mark" data-tone={tone}>
        <Icon name={icon} />
      </span>
      <div className="growth-ins-words">
        {kicker ? <span className="growth-ins-kicker">{kicker}</span> : null}
        <b>{title}</b>
      </div>
      {aside ? <div className="growth-ins-aside">{aside}</div> : null}
    </div>
  );
}

export function InspectorSection({ label, aside, children }: { label?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="growth-ins-sec">
      {label || aside ? (
        <div className="growth-ins-row">
          {label ? <h3 className="growth-ins-label">{label}</h3> : <span />}
          {aside}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export function InspectorFigures({ items, columns }: { items: ReadonlyArray<{ key: string; value: ReactNode; label: ReactNode }>; columns?: 2 | 3 }) {
  return (
    <dl className="growth-ins-figs" data-columns={columns ?? Math.min(3, items.length)}>
      {items.map((i) => (
        <div key={i.key}>
          <dt>{i.label}</dt>
          <dd>{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function InspectorText({ children }: { children: ReactNode }) {
  return <p className="growth-ins-p">{children}</p>;
}
