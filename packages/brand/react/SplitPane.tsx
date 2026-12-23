"use client";

import { type ComponentProps, type ReactNode } from "react";
import { cx } from "./cx";
import { SectionHead } from "./Frame";

export interface ListPaneProps extends Omit<ComponentProps<"section">, "title"> {
  /** Heading content for the list pane. */
  title: ReactNode;
  /** Optional count beside the heading. */
  count?: ReactNode;
  /** Optional tabs below the heading, normally Tabs with variant pills. */
  tabs?: ReactNode;
  /** Actions at the end of the list-pane heading. */
  actions?: ReactNode;
}
/** Tabs is a slot for the shared Tabs with variant="pills". */
export function ListPane({ title, count, tabs, actions, children, className, ...props }: ListPaneProps) {
  return <section {...props} className={cx("fx-list-pane", className)}>
    <div className="fx-list-pane-head"><SectionHead title={title} count={count} actions={actions} className="fx-list-pane-heading" />{tabs}</div>
    <div className="fx-list-pane-content">{children}</div>
  </section>;
}
