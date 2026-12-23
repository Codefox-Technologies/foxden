import type { ReactNode } from "react";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card } from "@/packages/brand/react/controls";

export function SettingsCard({ id, title, subtitle, aside, actions, wide = false, flush = false, children }: {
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
