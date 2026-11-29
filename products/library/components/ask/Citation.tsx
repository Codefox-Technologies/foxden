import type { Citation as CitationData } from "@/lib/ask/cite";
import styles from "./ask.module.css";

/** What a citation of a page that began as an answer saved from Ask says (lib/ask/saved.ts). */
export const SAVED_FROM_ASK_WORDS = "An answer saved from Ask, written by AI";

/**
 * One citation under a claim: the page at the version cited (a doc opens with the quote highlighted), and the
 * quote itself, so the reader sees what the claim rests on without leaving the panel. A page that began as an answer
 * saved from Ask says so, so an answer an AI wrote is never taken for a person's page.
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
