import type { ReactNode } from "react";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card } from "@/packages/brand/react/controls";

/**
 * One job on a settings page, as the suite's card: its name, one line on what it is, how it stands now (`aside`, a
 * chip) and what can be done at once (`actions`), then its fields. A page is a short column of these, so a person
 * reads the headings and finds the one they came for. `wide` lets a list or a table run the page's width; without it
 * the card keeps the reading measure.
 */
export function SettingsCard({ id, title, subtitle, aside, actions, wide = false, flush = false, children }: {
  /** The heading's id, which names the section. */
  id: string;
  title: ReactNode;
  subtitle?: ReactNode;
  aside?: ReactNode;
  actions?: ReactNode;
  wide?: boolean;
  /** The children bring their own inset (a list, a table, an accordion): no card body around them. */
  flush?: boolean;
  children?: ReactNode;
}) {
  return (
    <section className={`lib-section${wide ? "" : " lib-measure"}`} aria-labelledby={id}>
      <Card>
        <CardHeader title={<span id={id}>{title}</span>} subtitle={subtitle} aside={aside} actions={actions} ruled={children != null} />
        {children != null && (flush ? children : <CardBody>{children}</CardBody>)}
      </Card>
    </section>
  );
}
