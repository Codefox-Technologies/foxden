import type { ReactNode } from "react";
import { LocalTime } from "@/packages/brand/react/LocalTime";

export interface VersionRow {
  key: string;
  number: number;
  marks?: ReactNode;
  when: { words: string; at: Date };
  /** Asked for a later time. */
  asksFor?: Date | null;
  by: { name: string; agent: boolean } | null;
  note?: string | null;
  actions: ReactNode;
}

/** A name that already says agent is not said twice. */
function byWords(by: VersionRow["by"]): string {
  if (!by) return "by someone who has left";
  return by.agent && !/\bagent\b/i.test(by.name) ? `by ${by.name}, an agent` : `by ${by.name}`;
}

export function VersionList({ rows }: { rows: readonly VersionRow[] }) {
  return (
    <ol className="growth-versions">
      {rows.map((v) => (
        <li key={v.key} className="growth-versions-row">
          <span className="growth-page-version-head">
            <strong>Version {v.number}</strong>
            {v.marks}
          </span>
          <span className="growth-muted growth-versions-when">
            {`${v.when.words} `}
            <span className="growth-nowrap">
              <LocalTime at={v.when.at.toISOString()} format="datetime" />
            </span>
            {v.asksFor ? (
              <>
                {", for "}
                <span className="growth-nowrap">
                  <LocalTime at={v.asksFor.toISOString()} format="datetime" />
                </span>
              </>
            ) : null}
            {`, ${byWords(v.by)}`}
          </span>
          {v.note ? <span className="growth-muted growth-versions-when">{v.note}</span> : null}
          {v.actions}
        </li>
      ))}
    </ol>
  );
}
