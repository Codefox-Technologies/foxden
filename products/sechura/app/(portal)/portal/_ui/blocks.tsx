import Link from "next/link";
import type { PortalFieldMeta } from "@/lib/portal/format";
import { countOf } from "@/lib/portal/layout";
import type { ActivityItem, ApprovalItem, BoardMeta, BoardSummary, HistoryItem } from "@/lib/portal/views";
import { DecideButtons } from "./approve";
import { IconArrow, IconChat, IconEdit } from "./icons";
import { Avatar, tone, Value } from "./values";
import { Due, When } from "./when";

export function AskCard({ a }: { a: ApprovalItem }) {
  return (
    <article className="px-ask" aria-label={`Approval needed: ${a.displayId} ${a.title}`}>
      <div className="px-ask-what">
        <span className="px-ask-kicker">Your approval is needed</span>
        <Link className="px-ask-title" href={`/portal/r/${a.recordId}`}>{a.title}</Link>
        <div className="px-ask-meta">
          <span className="px-id">{a.displayId}</span>
          <span>{a.boardName}</span>
          <Due iso={a.dueAt} />
        </div>
      </div>
      {a.canAct
        ? <DecideButtons approvalId={a.approvalId} generation={a.generation} label={`${a.displayId} ${a.title}`} />
        : <p className="px-notice" style={{ margin: 0 }}>The team will take this one forward with you.</p>}
    </article>
  );
}

const OUTCOME: Record<string, { mark: string; cls: string; label: string }> = {
  approved: { mark: "✓", cls: "px-outcome-good", label: "Approved" },
  rejected: { mark: "✕", cls: "px-outcome-bad", label: "Rejected" },
  timed_out: { mark: "–", cls: "px-outcome-quiet", label: "Timed out" },
  cancelled: { mark: "–", cls: "px-outcome-quiet", label: "Withdrawn" },
  open: { mark: "…", cls: "px-outcome-quiet", label: "In progress" },
};

export function DecidedRow({ a }: { a: ApprovalItem }) {
  const o = OUTCOME[a.state] ?? OUTCOME.open!;
  const mine = a.decision === "approve" ? "You approved" : a.decision === "reject" ? "You sent it back" : null;
  return (
    <div className="px-decided">
      <span className={`px-outcome ${o.cls}`} aria-hidden="true">{o.mark}</span>
      <div style={{ minWidth: 0 }}>
        <Link href={`/portal/r/${a.recordId}`}>{a.title}</Link>
        <small>
          <span className="px-id">{a.displayId}</span>
          {mine && <> · {mine} <When iso={a.decidedAt!} relative /></>}
          {!mine && a.resolvedAt && <> · {o.label} <When iso={a.resolvedAt} relative /></>}
        </small>
      </div>
      <span className={`px-chip ${a.state === "approved" ? "px-c-moss" : a.state === "rejected" ? "px-c-rose" : "px-c-grey"}`}><span>{o.label}</span></span>
    </div>
  );
}

export function BoardCard({ b }: { b: BoardSummary }) {
  const total = b.mix.reduce((n, s) => n + s.n, 0);
  return (
    <div className="px-card">
      <Link href={`/portal/b/${b.id}`} className="px-boardcard" style={{ borderRadius: "inherit" }}>
        <div className="px-boardcard-head">
          <span className="px-boardcard-name">{b.name}</span>
          <span className="px-boardcard-n" aria-label={countOf(b.records, b.words)}>{b.records}</span>
        </div>
        {b.updating ? <p className="px-notice" style={{ margin: 0 }}>Being updated: back in a moment.</p>
          : total > 0 ? (
            <>
              <div className="px-mix" role="img" aria-label={b.mix.filter((s) => s.n).map((s) => `${s.n} ${s.label}`).join(", ")}>
                {b.mix.filter((s) => s.n).map((s) => <span key={s.id} className={tone(s.colour)} style={{ flex: s.n }} />)}
              </div>
              <div className="px-legend">{b.mix.filter((s) => s.n).map((s) => <span key={s.id}><i className={tone(s.colour)} />{s.n} {s.label}</span>)}</div>
            </>
          ) : <span className="px-legend">{b.records ? countOf(b.records, b.words) : "Nothing here yet"}</span>}
        <div className="px-boardcard-foot">
          <span>{b.awaiting ? `${b.awaiting} waiting on you` : "Open board"}</span>
          <IconArrow />
        </div>
      </Link>
    </div>
  );
}

export function ChangeLine({ field, attr, before, after }: { field: PortalFieldMeta | null; attr: string | null; before: unknown; after: unknown }) {
  if (attr === "title") return <>Renamed to <b>{String(after ?? "")}</b></>;
  if (!field) return <>Updated</>;
  if (field.type === "long_text") return <><b>{field.name}</b> was updated</>;
  if (field.type === "file") {
    const n = (Array.isArray(after) ? after.length : 0) - (Array.isArray(before) ? before.length : 0);
    return n > 0 ? <><b>{field.name}</b>: {n === 1 ? "a file was added" : `${n} files were added`}</> : <><b>{field.name}</b> changed</>;
  }
  const empty = before === null || before === undefined || before === "" || (Array.isArray(before) && !before.length);
  return (
    <>
      <b>{field.name}</b>{" "}
      {empty ? <>set to <Value field={field} value={after} compact inline /></>
        : <><Value field={field} value={before} compact inline /><span className="px-arrow" aria-label="to">→</span><Value field={field} value={after} compact inline /></>}
    </>
  );
}

export function Feed({ items, boards }: { items: ActivityItem[]; boards: Record<string, BoardMeta> }) {
  const fieldOf = (b: string, id: string | null | undefined) => (id ? boards[b]?.fields.find((f) => f.id === id) ?? null : null);
  return (
    <div className="px-feed">
      {items.map((i) => (
        <div key={i.key} className="px-feed-item">
          {i.kind === "comment"
            ? <span className="px-feed-icon" aria-hidden="true">{i.authorIsClient ? <Avatar name={i.authorName ?? ""} client /> : <IconChat />}</span>
            : <span className="px-feed-icon" aria-hidden="true"><IconEdit /></span>}
          <div className="px-feed-text">
            {i.kind === "comment"
              ? <><b>{i.authorName}</b> on <Link href={`/portal/r/${i.recordId}`}>{i.title}</Link><q>{i.body}</q></>
              : <><Link href={`/portal/r/${i.recordId}`}>{i.title}</Link>: <ChangeLine field={fieldOf(i.boardId, i.fieldId)} attr={i.attr ?? null} before={i.before} after={i.after} /></>}
            <span className="px-feed-when"><span className="px-id">{i.displayId}</span> · <When iso={i.at} relative /></span>
          </div>
        </div>
      ))}
    </div>
  );
}

export function History({ items, fields }: { items: HistoryItem[]; fields: PortalFieldMeta[] }) {
  const byId = new Map(fields.map((f) => [f.id, f]));
  return (
    <ol className="px-history">
      {items.map((h) => (
        <li key={h.id}>
          <span className="px-history-what"><ChangeLine field={h.fieldId ? byId.get(h.fieldId) ?? null : null} attr={h.attr} before={h.before} after={h.after} /></span>
          <span className="px-history-when"><When iso={h.at} relative /></span>
        </li>
      ))}
    </ol>
  );
}
