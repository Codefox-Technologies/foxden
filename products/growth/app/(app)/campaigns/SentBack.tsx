import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";

export interface SentBack {
  by: string | null;
  /** The viewer sent it back themself: "You sent it back". */
  mine?: boolean;
  at: string;
  reason: string;
}

/** Null for any other draft. */
export function sentBackOf(c: { sentBackAt: Date | null; sentBackReason: string | null; sentBackByName: string | null; sentBackBy?: string | null }, viewerId?: string): SentBack | null {
  return c.sentBackAt && c.sentBackReason ? { by: c.sentBackByName, mine: Boolean(viewerId && c.sentBackBy === viewerId), at: c.sentBackAt.toISOString(), reason: c.sentBackReason } : null;
}

export function SentBackNotice({ sentBack }: { sentBack: SentBack | null }) {
  if (!sentBack) return null;
  return (
    <Alert tone="warning" title={sentBack.mine ? "You sent it back" : `${sentBack.by ?? "A person"} sent it back`}>
      <span className="growth-stack-tight">
        <span className="growth-sent-back">&ldquo;{sentBack.reason}&rdquo;</span>
        <span className="growth-muted">
          <LocalTime at={sentBack.at} format="relative" />. A change, then asking again, sends it back for a person to release.
        </span>
      </span>
    </Alert>
  );
}
