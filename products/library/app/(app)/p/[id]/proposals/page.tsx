import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { formatRelativeTime } from "@codefox/shared/format";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { breadcrumbs, getPage } from "@/lib/pages/queries";
import { proposalsOf, type Proposal } from "@/lib/proposals/read";
import { ExactTitle } from "@/components/LocalTime";
import styles from "@/components/proposals/proposals.module.css";
import { Person } from "@/packages/brand/react/Avatar";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { STATUS_STATE, STATUS_WORDS } from "./status";
import { PageBand } from "@/components/shell/PageBand";
import { StateChip } from "@/components/StateChip";
import { personHueMap, type PersonHue } from "@/packages/brand/react/person-hues";
import { Crumbs, pageCrumbs } from "@/components/shell/Crumbs";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const user = await requirePageUser();
  const page = await getPage(getDb(), viewerOf(user), (await params).id);
  return { title: page ? `Suggestions on ${page.title}` : "Not found" };
}

function Row({ p, pageId, hue }: { p: Proposal; pageId: string; hue: PersonHue | undefined }) {
  const counts = [p.counts.waiting && `${p.counts.waiting} waiting`, p.counts.accepted && `${p.counts.accepted} accepted`, p.counts.rejected && `${p.counts.rejected} turned down`].filter(Boolean).join(", ");
  return (
    <li>
      {/* When it was suggested, which a reviewer's decision does not move (its updated time does). */}
      <Person name={p.proposer.name} size="xs" hue={hue} detail={<ExactTitle at={p.createdAt}>{formatRelativeTime(p.createdAt)}</ExactTitle>}>
        <Link className="lib-touch-link" href={`/p/${pageId}/proposals/${p.id}`}>Suggestion from {p.proposer.name}</Link>
      </Person>
      <StateChip state={STATUS_STATE[p.status]}>{STATUS_WORDS[p.status]}</StateChip>
      {p.source === "mcp" && <StateChip state="info">From an AI</StateChip>}
      <span className="fx-hint">{counts || "No changes yet"}, on version {p.baseVersion}</span>
    </li>
  );
}

/**
 * A page's suggestions (design §6.7): those waiting for review first, then those decided, each opening its
 * review. Everyone who reads the page sees them; missing, unreadable or in the trash is a 404 (§7.5).
 */
export default async function ProposalsPage({ params }: Props) {
  const user = await requirePageUser();
  const id = (await params).id;
  const viewer = { ...viewerOf(user), kind: user.kind };
  const all = await proposalsOf(getDb(), viewer, id, { status: "all" });
  if (!all) notFound();
  const page = (await getPage(getDb(), viewer, id))!;
  const waiting = all.filter((p) => p.status === "open" && p.counts.waiting > 0);
  const decided = all.filter((p) => p.status !== "open");
  // Each proposer one colour on this screen (den canon v9, 7.9), by their id, waiting ones first.
  const hues = personHueMap([...waiting, ...decided].map((p) => ({ id: p.proposer.id })));
  return (
    <div className="lib-page">
      <Crumbs items={pageCrumbs(page, await breadcrumbs(getDb(), page), [{ label: "Suggestions" }])} />
      <PageBand>
        <PageHeader title="Suggestions" description="Changes suggested to this page, each reviewed by someone who can edit it." />
      </PageBand>
      {waiting.length === 0 && decided.length === 0 ? (
        <EmptyState title="No suggestions yet" hint="Anyone this space lets suggest can press Suggest on the page and type: their changes wait here for review." />
      ) : (
        <>
          <section className="lib-section" aria-labelledby="waiting">
            <h2 id="waiting">Waiting for review</h2>
            {waiting.length ? <ul className={styles.list}>{waiting.map((p) => <Row key={p.id} p={p} pageId={page.id} hue={hues.get(p.proposer.id)} />)}</ul> : <p className="fx-hint">Nothing waits for review.</p>}
          </section>
          {decided.length > 0 && (
            <section className="lib-section" aria-labelledby="decided">
              <h2 id="decided">Decided</h2>
              <ul className={styles.list}>{decided.map((p) => <Row key={p.id} p={p} pageId={page.id} hue={hues.get(p.proposer.id)} />)}</ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
