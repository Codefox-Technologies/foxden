import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EmptyState } from "@/packages/brand/react/feedback";
import { shownValue, stageOf, type PortalFieldMeta } from "@/lib/portal/format";
import { linkedFields, resolveLayout, type PortalSection } from "@/lib/portal/layout";
import type { CommentItem, RecordPage } from "@/lib/portal/views";
import { AskCard, DecidedRow, History } from "../../../_ui/blocks";
import { Composer, ReplyToggle, UploadButton } from "../../../_ui/composer";
import { recordPageOf } from "../../../_ui/context";
import { FollowButton, MarkRead } from "../../../_ui/interactive";
import { Avatar, FileTiles, StageChip, Value } from "../../../_ui/values";
import { When } from "../../../_ui/when";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ record: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const page = await recordPageOf((await params).record);
  return { title: page ? `${page.record.displayId} ${page.record.title}` : "Not found" };
}

/** Read from the account's projection. Anything the client can't see, a random id included, is the same 404. */
export default async function RecordPagePortal({ params }: Params) {
  const page = await recordPageOf((await params).record);
  if (!page) notFound();
  const { board } = page;
  const can = (a: string) => board.actions.includes(a as never) && !page.record.reference;
  const layout = resolveLayout(board.fields, board.layout);
  const { status, words } = layout;
  const stage = status ? stageOf(status, page.record.values[status.id]) : null;
  const awaiting = page.approvals.filter((a) => a.awaiting);
  const past = page.approvals.filter((a) => !a.awaiting);
  const detail = layout.details;
  const sections: Record<PortalSection, React.ReactNode> = {
    details: (
      <section key="details" className="px-card px-card-pad" aria-labelledby="details">
        <h2 id="details" className="px-card-title">{words.details}</h2>
        {detail.length ? <Details page={page} fields={detail} canUpload={can("upload")} /> : <p className="px-empty" style={{ margin: 0 }}>Nothing more to show here.</p>}
      </section>
    ),
    links: page.links.filter((g) => g.items.length).map((g) => (
      <section key={g.field.id} className="px-card px-card-pad" aria-label={g.field.name}>
        <h2 className="px-card-title">{g.field.name} <span className="px-count">{g.items.length}</span></h2>
        <div className="px-linked">
          {g.items.map((t) => {
            const tb = page.boards[t.boardId];
            const shownFields = tb ? linkedFields(resolveLayout(tb.fields, tb.layout), tb.fields, t.values) : [];
            const body = (
              <>
                <span style={{ minWidth: 0 }}><strong>{t.title}</strong><small className="px-id">{t.displayId}</small></span>
                <span className="px-ref-values">
                  {shownFields.map((f) => shownValue(f, t.values[f.id]).kind !== "empty" && <span key={f.id}><Value field={f} value={t.values[f.id]} compact /></span>)}
                </span>
              </>
            );
            return t.reference ? <div key={t.id}>{body}</div> : <Link key={t.id} href={`/portal/r/${t.id}`}>{body}</Link>;
          })}
        </div>
      </section>
    )),
    conversation: !page.record.reference && (
      <section key="conversation" className="px-card px-card-pad" aria-labelledby="conversation">
        <h2 id="conversation" className="px-card-title">{words.conversation} <span className="px-count">{page.comments.filter((c) => !c.deleted).length || ""}</span></h2>
        <Conversation recordId={page.record.id} comments={page.comments} canComment={can("comment")} canAttach={can("upload")} />
      </section>
    ),
  };
  return (
    <>
      <nav className="px-crumbs" aria-label="Breadcrumb">
        {page.record.reference ? <span>{board.name}</span> : <Link href={`/portal/b/${board.id}`}>{board.name}</Link>}
        <span aria-hidden="true">/</span>
        <span className="px-id">{page.record.displayId}</span>
      </nav>
      <header className="px-recordhead">
        <div>
          <h1 className="px-title">{page.record.title}</h1>
          {/* The ID is already the breadcrumb's last step. */}
          {stage && <div className="px-recordhead-meta"><StageChip label={stage.label} colour={stage.colour} large /></div>}
        </div>
        {(can("follow") || (page.record.following && !page.record.reference)) && <FollowButton recordId={page.record.id} following={page.record.following} />}
      </header>
      {(page.unreadStatus || page.comments.some((c) => c.unread)) && <MarkRead recordId={page.record.id} />}

      {awaiting.length > 0 && <div className="px-stack" style={{ marginBottom: 20 }}>{awaiting.map((a) => <AskCard key={a.approvalId} a={a} />)}</div>}

      <div className="px-grid px-grid-record">
        <div className="px-stack">{layout.sections.map((k) => sections[k])}</div>

        {!page.record.reference && (
          <aside className="px-stack px-sticky">
            <section className="px-card px-card-pad" aria-labelledby="activity">
              <h2 id="activity" className="px-card-title">{words.activity}</h2>
              {page.history.length
                ? <History items={page.history} fields={board.fields} />
                : <p className="px-empty" style={{ margin: 0, fontSize: 14 }}>No changes since this was shared with you.</p>}
            </section>
            {past.length > 0 && (
              <section className="px-card px-card-pad" aria-labelledby="approvals">
                <h2 id="approvals" className="px-card-title">Approvals</h2>
                <div>{past.map((a) => <DecidedRow key={a.approvalId} a={a} />)}</div>
              </section>
            )}
          </aside>
        )}
      </div>
    </>
  );
}

function Details({ page, fields, canUpload }: { page: RecordPage; fields: PortalFieldMeta[]; canUpload: boolean }) {
  return (
    <dl className="px-fields">
      {fields.map((f) => (
        <div key={f.id} className="px-field">
          <dt>{f.name}</dt>
          <dd>
            <Value field={f} value={page.record.values[f.id]} />
            {f.type === "file" && canUpload && <div style={{ marginTop: 10 }}><UploadButton recordId={page.record.id} fieldId={f.id} label={`Add to ${f.name}`} /></div>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Conversation({ recordId, comments, canComment, canAttach }: { recordId: string; comments: CommentItem[]; canComment: boolean; canAttach: boolean }) {
  const ids = new Set(comments.map((c) => c.id));
  const top = comments.filter((c) => !c.parentId || !ids.has(c.parentId));
  const repliesOf = (id: string) => comments.filter((c) => c.parentId === id);
  return (
    <div className="px-thread">
      {top.length === 0 && (
        <EmptyState bare headingLevel={3} title="No messages yet"
          hint={canComment ? "Ask a question or share an update: the team sees it straight away." : "Messages from the team will appear here."} />
      )}
      {top.map((c) => (
        <div key={c.id}>
          <Message c={c} />
          {repliesOf(c.id).length > 0 && <div className="px-replies">{repliesOf(c.id).map((r) => <Message key={r.id} c={r} />)}</div>}
          {canComment && !c.deleted && <div className="px-replyrow"><ReplyToggle recordId={recordId} parentId={c.id} canAttach={canAttach} /></div>}
        </div>
      ))}
      {canComment && <Composer recordId={recordId} canAttach={canAttach} />}
    </div>
  );
}

function Message({ c }: { c: CommentItem }) {
  return (
    <div className="px-msg" tabIndex={-1} id={`c-${c.id}`} data-unread={c.unread || undefined}>
      <Avatar name={c.authorName} large client={c.authorIsClient} />
      <div style={{ minWidth: 0 }}>
        <div className="px-msg-head">
          <b>{c.authorName}</b>
          {!c.authorIsClient && <span className="px-tag">Team</span>}
          {c.unread && <span className="px-tag px-tag-new">New</span>}
          <When iso={c.createdAt} relative />
          {c.editedAt && !c.deleted && <span className="px-history-when">edited</span>}
        </div>
        {c.deleted ? <p className="px-msg-body px-msg-body-deleted">This message was removed.</p> : <p className="px-msg-body" style={{ margin: "4px 0 0" }}>{c.body}</p>}
        {c.files.length > 0 && <div className="px-msg-files"><FileTiles files={c.files} /></div>}
      </div>
    </div>
  );
}
