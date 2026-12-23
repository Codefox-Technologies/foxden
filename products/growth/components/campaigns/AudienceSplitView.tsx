import type { CSSProperties, ReactNode } from "react";
import { FluidStackBar, fluidToneColor, type FluidTone } from "@/packages/brand/react/FluidCharts";
import { figure } from "@/lib/audience/words";

export interface SplitGroupView {
  key: string;
  label: string;
  n: number;
  /** The number as a link to the people behind it, or the number alone. */
  link?: (n: string) => ReactNode;
}

// A row's swatch keys its own part of the bar; the last three are emails.css's series.
const TONE: Record<string, FluidTone> = { receive: "accent", unsubscribed: "warning", no_permission: "neutral", do_not_mail: "danger", archived: "split-archived", no_address: "split-no-address", capped: "split-capped" };

/** `lead` false: the number who will get it is said elsewhere on the page, so not here. */
export function AudienceSplitView({ groups, lead: sayLead = true }: { groups: readonly SplitGroupView[]; lead?: boolean }) {
  const lead = sayLead ? groups[0] : undefined;
  const any = groups.some((g) => g.n > 0);
  return (
    <div className="growth-audience-split">
      {lead ? (
        <p className="growth-audience-lead">
          {lead.n > 0 ? <span aria-hidden="true" className="fx-fchart-swatch" style={{ "--fx-chart-colour": fluidToneColor(TONE[lead.key] ?? "accent") } as CSSProperties} /> : null}
          <b>{lead.n > 0 && lead.link ? lead.link(figure(lead.n)) : figure(lead.n)}</b>
          <span>{lead.label.toLowerCase()}</span>
        </p>
      ) : null}
      {any ? <FluidStackBar legend={false} parts={groups.filter((g) => g.n > 0).map((g) => ({ key: g.key, label: g.label, value: g.n, valueLabel: figure(g.n), tone: TONE[g.key] ?? "neutral" }))} /> : null}
      <ul className="growth-split">
        {groups.filter((g, i) => i > 0 && g.n > 0).map((g) => (
          <li key={g.key} className="growth-split-row" style={{ "--fx-chart-colour": fluidToneColor(TONE[g.key] ?? "neutral") } as CSSProperties}>
            <span className="growth-split-key">
              <span aria-hidden="true" className="fx-fchart-swatch" />
              {g.label}
            </span>
            {g.n > 0 && g.link ? g.link(figure(g.n)) : <span>{figure(g.n)}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
