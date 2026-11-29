import { citationHref } from "@/lib/ask/cite";
import type { FollowupPoint } from "@/lib/db/schema";
import styles from "./followup.module.css";

/**
 * Where each point of a follow-up draft comes from (B5): the room item, the page and the version the room showed the
 * reader, and the words quoted, each opening at that version. Drawn under the draft for the person who sends it.
 */
export function FollowupSources({ points }: { points: FollowupPoint[] }) {
  const cited = points.flatMap((p) => p.citations);
  if (!cited.length) return <p className="fx-hint">No point in this draft could be checked against the room&apos;s items, so it cites nothing: read every line before you send it.</p>;
  return (
    <ul className={styles.sources} aria-label="Where the draft comes from">
      {cited.map((c, i) => (
        <li key={`${c.versionId}-${i}`} className={styles.source}>
          <span>
            <a href={citationHref({ id: c.pageId, kind: c.kind }, c.version, c.quote)}>{c.title}</a>, version {c.version}, shown as {c.item}
          </span>
          <span className={styles.quote}>&ldquo;{c.quote}&rdquo;</span>
        </li>
      ))}
    </ul>
  );
}
