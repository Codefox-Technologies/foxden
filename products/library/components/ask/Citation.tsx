import type { Citation as CitationData } from "@/lib/ask/cite";
import styles from "./ask.module.css";

const SAVED_FROM_ASK_WORDS = "An answer saved from Ask, written by AI";

/**
 * A page that began as an answer saved from Ask says so, so an answer an AI wrote is never taken for a
 * person's page.
 */
export function Citation({ citation }: { citation: CitationData }) {
  return (
    <li className={styles.citation}>
      <a href={citation.href}>
        {citation.page.title}
        <span>
          {citation.page.space.name} · version {citation.version}
          {citation.savedFromAsk && ` · ${SAVED_FROM_ASK_WORDS}`}
        </span>
      </a>
      <q>{citation.quote.replace(/\s+/g, " ")}</q>
    </li>
  );
}
