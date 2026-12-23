import type { ComponentProps, ReactNode } from "react";
import { HeadBand } from "@/packages/brand/react/Frame";
import { PageHeader } from "@/packages/brand/react/feedback";

export const PAGE_MAX = "var(--cape-page-max)";

export function Page({ composition = "collection", title, description, actions, back, state, band, className, children }: {
  composition?: ComponentProps<typeof HeadBand>["composition"];
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  back?: ComponentProps<typeof PageHeader>["back"];
  state?: ReactNode;
  band?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return <main className={className ? `fx-page ${className}` : "fx-page"}>
    <HeadBand composition={composition} maxWidth={PAGE_MAX}>
      <PageHeader title={title} description={description} actions={actions} back={back} state={state} />
      {band}
    </HeadBand>
    <div className="cape-page">{children}</div>
  </main>;
}
