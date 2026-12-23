import { Icon, type IconName } from "@/packages/brand/react/icons";
import { MailThumb } from "@/components/moments/MailThumb";
import type { CalendarKind } from "@/lib/outward/types";

const KIND_ICON: Partial<Record<CalendarKind, IconName>> = {
  journey: "route", page: "layout", form: "clipboard-list", short_link: "link", reply: "message-square", outreach_reply: "message-square", sequence: "send", guide: "book-open",
  site: "globe", site_tracking: "globe", archive_entry: "mail", results_share: "chart-column", results_report: "mail", ad_audience: "users", ad_conversion: "target",
  score_rules: "gauge", person_erase: "user-x", blog_post: "notebook-text",
};

export function ItemThumb({ kind, picture, line, subject, accent, icon, className }: {
  kind: string;
  picture?: string | null;
  line?: string | null;
  subject?: string | null;
  /** The company's colour, for a letter. */
  accent?: string | null;
  icon?: IconName;
  className?: string;
}) {
  const cls = ["growth-item-thumb", className].filter(Boolean).join(" ");
  if (picture) return <span className={cls} data-kind="photo"><img src={picture} alt="" loading="lazy" draggable={false} /></span>;
  if (kind === "campaign") {
    return (
      <span className={cls} data-kind="mail">
        <MailThumb subject={subject ?? ""} brand={accent ? { accent } : undefined} size="sm" />
      </span>
    );
  }
  if (kind === "post" && line) return <span className={cls} data-kind="words" aria-hidden="true">“</span>;
  return <span className={cls} data-kind="icon"><Icon name={icon ?? KIND_ICON[kind as CalendarKind] ?? (kind === "post" ? "send" : "calendar")} size={16} /></span>;
}
