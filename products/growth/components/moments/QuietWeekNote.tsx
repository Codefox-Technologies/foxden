import NextLink from "next/link";
import { Icon } from "@/packages/brand/react/icons";

export interface QuietWeekNoteProps {
  /** "Quiet week" by default. */
  title?: string;
  line: string;
  /** "Plan one" by default. */
  action?: string;
  href?: string;
  onClick?: () => void;
}

export function QuietWeekNote({ title = "Quiet week", line, action = "Plan one", href, onClick }: QuietWeekNoteProps) {
  const inner = (
    <>
      <b className="growth-quiet-title">{title}</b>
      <span className="growth-quiet-line">{line}</span>
      <span className="growth-quiet-act"><Icon name="plus" size={12} aria-hidden="true" />{action}</span>
    </>
  );
  if (href) return <NextLink href={href} className="growth-quiet">{inner}</NextLink>;
  return <button type="button" className="growth-quiet" onClick={onClick}>{inner}</button>;
}
