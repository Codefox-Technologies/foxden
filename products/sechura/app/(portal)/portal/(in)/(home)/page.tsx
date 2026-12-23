import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/packages/brand/react/feedback";
import { portalApprovals, portalHome } from "@/lib/portal/views";
import { AskCard, BoardCard, DecidedRow, Feed } from "../../_ui/blocks";
import { portalContext } from "../../_ui/context";
import { IconPlus } from "../../_ui/icons";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Home" };

export default async function PortalHome() {
  const { brand, actor, accountName, shell } = await portalContext();
  const [home, approvals] = await Promise.all([portalHome(actor), portalApprovals(actor)]);
  const first = actor.name.split(/\s+/)[0] || actor.name;
  const open = shell.boards.reduce((n, b) => n + b.mix.filter((s) => s.category === "open" || s.category === "waiting").reduce((m, s) => m + s.n, 0), 0);
  const done = shell.boards.reduce((n, b) => n + b.mix.filter((s) => s.category === "done").reduce((m, s) => m + s.n, 0), 0);
  const requestable = shell.boards.filter((b) => b.canRequest);
  return (
    <>
      <section className="px-hello" aria-labelledby="hello">
        <div>
          <p className="px-eyebrow">{accountName}</p>
          <h1 id="hello" className="px-title">Hello, {first}</h1>
          <p className="px-lede">
            {shell.awaiting
              ? `${brand.firm} is waiting on you for ${shell.awaiting === 1 ? "one approval" : `${shell.awaiting} approvals`}. Everything else is below.`
              : `Here's where things stand with ${brand.firm.replace(/\.$/, "")}.`}
          </p>
        </div>
        <div className="px-figures">
          <div className={`px-figure${shell.awaiting ? " px-figure-accent" : ""}`}><b>{shell.awaiting}</b><span>Waiting on you</span></div>
          <div className="px-figure"><b>{open}</b><span>Open</span></div>
          <div className="px-figure"><b>{done}</b><span>Done</span></div>
        </div>
      </section>

      {approvals.awaiting.length > 0 && (
        <section className="px-section" aria-labelledby="waiting">
          <div className="px-section-head">
            <h2 id="waiting" className="px-section-title">Waiting on you</h2>
          </div>
          <div className="px-stack">{approvals.awaiting.map((a) => <AskCard key={a.approvalId} a={a} />)}</div>
        </section>
      )}

      {shell.boards.length === 0 ? (
        <section className="px-section">
          <div className="px-card px-card-pad">
            <EmptyState title="Nothing shared with you yet" hint={`When ${brand.firm} shares work with you, it appears here. You'll get an email when something needs you.`} />
          </div>
        </section>
      ) : (
        <div className="px-grid px-grid-record px-section">
          <section aria-labelledby="boards">
            <div className="px-section-head">
              <h2 id="boards" className="px-section-title">Your work with {brand.firm}</h2>
            </div>
            <div className="px-grid px-grid-2">{shell.boards.map((b) => <BoardCard key={b.id} b={b} />)}</div>
            {requestable.length > 0 && (
              <div className="px-card px-card-pad px-ask" data-one={requestable.length === 1 || undefined} style={{ marginTop: 16, display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                <div>
                  <b style={{ display: "block", fontSize: "var(--sx-text-lg)" }}>Need something?</b>
                  <span style={{ color: "var(--fx-muted)", fontSize: 14 }}>Raise a request and the team picks it up.</span>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {requestable.map((b) => <Link key={b.id} className="fx-btn fx-btn-primary" href={`/portal/b/${b.id}/new`}><IconPlus />{requestable.length > 1 ? b.name : "Raise a request"}</Link>)}
                </div>
              </div>
            )}
          </section>
          <section aria-labelledby="latest">
            <div className="px-section-head"><h2 id="latest" className="px-section-title">Latest</h2></div>
            <div className="px-card px-card-pad">
              {home.activity.length
                ? <Feed items={home.activity.slice(0, 8)} boards={home.boards} />
                : <EmptyState bare headingLevel={3} title="All quiet" hint="Changes and messages will show up here." />}
            </div>
          </section>
        </div>
      )}

      {approvals.past.length > 0 && (
        <details className="px-section">
          <summary className="px-section-title">What you decided ({approvals.past.length})</summary>
          <div className="px-card px-card-pad">{approvals.past.map((a) => <DecidedRow key={a.approvalId} a={a} />)}</div>
        </details>
      )}
    </>
  );
}
