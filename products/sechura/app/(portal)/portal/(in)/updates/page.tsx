import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/packages/brand/react/feedback";
import { portalUpdates } from "@/lib/portal/views";
import { portalContext } from "../../_ui/context";
import { ChangeLine } from "../../_ui/blocks";
import { IconEdit } from "../../_ui/icons";
import { MarkAllRead } from "../../_ui/interactive";
import { Avatar } from "../../_ui/values";
import { When } from "../../_ui/when";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Updates" };

/** Read from the account's own copy (lib/portal/views.ts portalUpdates). */
export default async function UpdatesPage({ searchParams }: { searchParams: Promise<{ show?: string | string[] }> }) {
  const { actor, brand } = await portalContext();
  const { items: all, unread, boards } = await portalUpdates(actor);
  // Only the new ones, while there are any: once they are all read, the whole list again.
  const onlyNew = (await searchParams).show === "unread" && unread > 0;
  const items = onlyNew ? all.filter((i) => i.unread) : all;
  const fieldOf = (board: string, id: string) => boards[board]?.fields.find((f) => f.id === id) ?? null;
  return (
    <>
      <header className="px-pagehead">
        <div>
          <h1 className="px-title">Updates</h1>
          <p className="px-lede">{unread
            ? `${unread === 1 ? "One new update" : `${unread} new updates`} from ${brand.firm} on what you follow.`
            : `Messages and changes from ${brand.firm} on what you follow, newest first.`}</p>
        </div>
        {unread > 0 && <div className="px-pagehead-actions"><MarkAllRead /></div>}
      </header>
      {unread > 0 && (
        <div className="px-toolbar">
          <nav className="px-filters" aria-label="Show">
            <Link href="/portal/updates" aria-current={!onlyNew ? "true" : undefined}>All</Link>
            <Link href="/portal/updates?show=unread" aria-current={onlyNew ? "true" : undefined}>New <b>{unread}</b></Link>
          </nav>
        </div>
      )}
      {onlyNew && items.length < unread && (
        <p className="px-lede">{unread - items.length === 1 ? "One more new update is" : `${unread - items.length} more new updates are`} older than this list goes back. Mark all as read to clear {unread - items.length === 1 ? "it" : "them"}.</p>
      )}
      {items.length === 0 ? (
        <div className="px-card px-card-pad">
          <EmptyState bare title="Nothing new" hint={`Follow something and, when ${brand.firm} writes on it or moves it along, you hear here and by email.`} />
        </div>
      ) : (
        <ol className="px-card px-updates" aria-label="Updates">
          {items.map((i) => i.kind === "status" ? (
            <li key={i.key} className="px-update" data-unread={i.unread || undefined}>
              <Link href={`/portal/r/${i.recordId}`} className="px-update-link">
                <span className="px-feed-icon" aria-hidden="true"><IconEdit /></span>
                <span className="px-update-text">
                  <span className="px-update-head">
                    <b>{brand.firm}</b> updated <span className="px-update-title">{i.title}</span>
                    {i.unread && <span className="px-update-dot" aria-label="New" />}
                  </span>
                  {i.changes.map((c) => <span key={c.fieldId}><ChangeLine field={fieldOf(i.boardId, c.fieldId)} attr={null} before={c.before} after={c.after} /></span>)}
                  <span className="px-feed-when"><span className="px-id">{i.displayId}</span> · <When iso={i.at} relative /></span>
                </span>
              </Link>
            </li>
          ) : (
            <li key={i.key} className="px-update" data-unread={i.unread || undefined}>
              <Link href={`/portal/r/${i.recordId}#c-${i.commentId}`} className="px-update-link">
                <Avatar name={i.authorName} large />
                <span className="px-update-text">
                  <span className="px-update-head">
                    <b>{i.authorName}</b> {i.reply ? "replied to you on" : "wrote on"} <span className="px-update-title">{i.title}</span>
                    {i.unread && <span className="px-update-dot" aria-label="New" />}
                  </span>
                  <q>{i.body}</q>
                  <span className="px-feed-when"><span className="px-id">{i.displayId}</span> · <When iso={i.at} relative /></span>
                </span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
