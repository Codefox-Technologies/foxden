import Link from "next/link";
import { formatRelativeTime } from "@codefox/shared/format";
import type { PageProposalView } from "@/lib/proposals/new-page";
import { ExactTitle } from "@/components/LocalTime";
import { StateChip } from "@/components/StateChip";
import { Person } from "@/packages/brand/react/Avatar";
import styles from "./proposals.module.css";

/**
 * A space's proposed pages (0060), under its pages: each new page an AI proposed here, waiting for a person to accept it
 * into the tree, with who proposed it, when, and where it would go. Each opens its review.
 */
export function ProposedPages({ slug, proposals, canReview }: { slug: string; proposals: PageProposalView[]; canReview: boolean }) {
  return (
    <section className="lib-section" aria-labelledby="proposed-pages-heading" id="proposed-pages">
      <h2 id="proposed-pages-heading">Suggested pages</h2>
      <p className="fx-hint">{canReview ? "New pages waiting for you, or anyone who edits this space, to accept or decline." : "New pages waiting for someone who edits this space to accept or decline."}</p>
      <ul className={styles.list}>
        {proposals.map((p) => (
          <li key={p.id}>
            <Person name={p.proposer.name} size="xs" detail={<ExactTitle at={p.createdAt}>{formatRelativeTime(p.createdAt)}</ExactTitle>}>
              <Link href={`/s/${slug}/proposed/${p.id}`}>{p.title}</Link>
            </Person>
            <StateChip state="attention">Suggested</StateChip>
            {p.fromAi && <StateChip state="info">From an AI</StateChip>}
            <span className="fx-hint">{p.parent ? `under ${p.parent.title}` : "at the top of the space"}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
