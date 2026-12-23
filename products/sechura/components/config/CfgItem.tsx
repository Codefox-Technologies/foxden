import type { ComponentType, ReactNode } from "react";
import { ICON } from "@/components/ui/icons";
import { Chip } from "@/packages/brand/react/controls";

type Icon = ComponentType<{ size?: number; strokeWidth?: number; "aria-hidden"?: boolean }>;

/** Hook-free, so the pages stay server components. */
export function CfgItem({ label, as: Tag = "section", level = 2, icon: Ico, title, tags = [], summary, actions, edit, editLabel = "Edit", children }: {
  /** The region's accessible name, e.g. "SLA policy Call-out". */
  label: string;
  as?: "section" | "article";
  /** h3 when the items sit under a section's own h2. */
  level?: 2 | 3;
  icon?: Icon;
  title: ReactNode;
  tags?: ReactNode[];
  summary?: ReactNode;
  actions?: ReactNode;
  /** The editor, shown under an Edit disclosure. */
  edit?: ReactNode;
  editLabel?: string;
  children?: ReactNode;
}) {
  const H = level === 3 ? "h3" : "h2";
  return (
    <Tag className="sx-cfg-item" aria-label={label}>
      <div className="sx-cfg-item-head">
        {Ico && <span className="sx-cfg-item-icon" aria-hidden><Ico {...ICON} aria-hidden /></span>}
        <div className="sx-cfg-item-text">
          <H className="sx-cfg-item-title">
            {title}
            {tags.filter(Boolean).length > 0 && <small className="sx-cfg-item-tags">{tags.filter(Boolean).map((t, i) => <Chip key={i} tone="quiet">{t}</Chip>)}</small>}
          </H>
          {summary && <p className="sx-cfg-item-summary">{summary}</p>}
        </div>
        {actions && <div className="sx-cfg-item-actions">{actions}</div>}
      </div>
      {children && <div className="sx-cfg-item-body">{children}</div>}
      {edit && <details className="sx-cfg-item-edit"><summary>{editLabel}</summary>{edit}</details>}
    </Tag>
  );
}
