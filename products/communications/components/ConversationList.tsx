"use client";
import { clockTime, formatDateTime } from "@codefox/shared/format";
import { Avatar, Person } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { List, ListGroup, ListItem } from "@/packages/brand/react/List";
import { ListPane } from "@/packages/brand/react/SplitPane";
import { Dot } from "@/packages/brand/react/Marks";
import { WaitGauge } from "@/packages/brand/react/Now";
import { tagHueFor } from "@/packages/brand/react/urgency";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Loading, SkeletonRows } from "@/packages/brand/react/Skeleton";
import { PaneHandle } from "@/packages/brand/react/PaneHandle";
import type { ConversationSummary, StaffWorkspace } from "@/lib/client/types";
import { activeChips, CLEARED, waitedFor, type ListView, type RowGroup } from "./list-view";
import { ProductMark } from "@/packages/brand/react/Lockup";
import { ErrorNotice } from "./ErrorNotice";
import { REPLY_BREACH_MS, REPLY_LINE_MS } from "./reply-clock";
import { plainText } from "@/lib/client/plain-text";

// Culpeo's instrument in the list (den canon v9, §8): the 28px gauge in every
// open row, neutral, then amber past the hour, then ruby past four. The
// thresholds are the reply clock's own, in minutes, so the row and the open
// conversation's clock are the same reading at two sizes.
const LINE_MINUTES = REPLY_LINE_MS / 60_000;
const BREACH_MINUTES = REPLY_BREACH_MS / 60_000;

/* Where a conversation came from, when it is not the web chat every inbox has:
   a WhatsApp conversation is answered on a phone with a 24-hour window, and a
   Slack mirror means teammates may be replying from there. A web mark down
   every row would say the same word the whole way down, so web stays quiet.
   The thread head wears the same marks with their words; a row is narrow and
   already carries the inbox, the holder and the wait, so there it is the icon,
   with the word kept for assistive tech and the tooltip. */
export function MediumMarks({ item, compact = false }: { item: Pick<ConversationSummary, "channel" | "inSlack">; compact?: boolean }) {
  const word = (text: string) => (compact ? <span className="fx-sr-only">{text}</span> : text);
  return (
    <>
      {item.channel === "whatsapp" && (
        <Chip size="sm" tone="quiet" icon={<Icon name="smartphone" size={12} />} title="Arrived by WhatsApp">
          {word("WhatsApp")}
        </Chip>
      )}
      {item.inSlack && (
        <Chip size="sm" tone="quiet" icon={<Icon name="hash" size={12} />} title="Mirrored into a Slack thread">
          {word("Slack")}
        </Chip>
      )}
    </>
  );
}

export function ConversationList({
  workspace,
  groups,
  selected,
  onSelect,
  view,
  change,
  searching,
  clearSearch,
  now,
  loading,
  error,
  retry,
  more,
  loadMore,
  loadingMore,
}: {
  workspace: StaffWorkspace;
  // The visible rows, already filtered and grouped, in the order j/k steps.
  groups: RowGroup[];
  selected: string | null;
  onSelect: (id: string) => void;
  view: ListView;
  change: (patch: Partial<ListView>) => void;
  // The search box lives in the head band now, so the empty state has to be
  // told whether one is running, and its way out has to reach back up to it.
  searching: boolean;
  clearSearch: () => void;
  now: number;
  loading: boolean;
  error: string;
  retry: () => void;
  more: boolean;
  loadMore: () => void;
  loadingMore: boolean;
}) {
  const count = groups.reduce((sum, group) => sum + group.items.length, 0);
  const filtered = searching || activeChips(view, workspace).length > 0;
  // With one channel every row would name the same one.
  const manyInboxes = workspace.inboxes.length > 1;
  const noInbox = workspace.inboxes.length === 0;
  const inboxName = (id: string) =>
    workspace.inboxes.find((inbox) => inbox.id === id)?.name ?? "Web";
  // A row's own facts, in the order the eye runs down them: the channel, who
  // holds it, and how the wait stands. The gauge replaces the word "Waiting"
  // this row used to spell out.
  const facts = (item: ConversationSummary) => {
    const waited = item.waitingSince && item.status !== "resolved" ? item.waitingSince : null;
    return (
      <>
        <MediumMarks item={item} compact />
        {manyInboxes && (
          <Dot hue={tagHueFor(inboxName(item.inboxId))} size="sm">
            {inboxName(item.inboxId)}
          </Dot>
        )}
        <Person
          name={item.assigneeName ?? (item.handledBy === "agent" ? "Agent" : undefined)}
          empty={!item.assigneeName && item.handledBy !== "agent"}
          you={item.assigneeId === workspace.user.id}
          size="xs"
          mark={item.handledBy === "agent" ? <ProductMark app="communications" size={12} className="brand-mark" /> : undefined}
        />
        {item.needsMe && (
          <Chip size="sm" tone="accent">
            Needs you
          </Chip>
        )}
        {/* Tags, compactly: the first two, then how many more. The thread head has them all. */}
        {item.tags.slice(0, 2).map((tag) => (
          <Chip key={tag} size="sm" title={tag}>
            {tag}
          </Chip>
        ))}
        {item.tags.length > 2 && (
          <Chip size="sm" title={item.tags.slice(2).join(", ")}>
            +{item.tags.length - 2}
          </Chip>
        )}
        {waited ? (
          <WaitGauge
            elapsed={Math.max(0, (now - Date.parse(waited)) / 60_000)}
            line={LINE_MINUTES}
            breach={BREACH_MINUTES}
          >
            {waitedFor(waited, now)}
          </WaitGauge>
        ) : item.status === "resolved" ? (
          <Chip size="sm" tone="success">
            Resolved
          </Chip>
        ) : item.status === "waiting" ? (
          <Chip size="sm" tone="warning">
            Waiting
          </Chip>
        ) : (
          // An open row with nobody waiting on it says so for assistive tech
          // and stays quiet: "Open" down every row of a mostly-open queue said
          // the same word the whole way down.
          <span className="fx-sr-only">Open</span>
        )}
      </>
    );
  };
  // The last message may be a Markdown reply; the row shows its words, not its marks.
  const preview = (item: ConversationSummary) => {
    const text = plainText(item.preview);
    return text.startsWith(item.subject) ? text : `${item.subject} · ${text}`;
  };
  const row = (item: ConversationSummary) => (
    <ListItem
      key={item.id}
      // The one class the row keeps of its own; the keyboard handler in
      // InboxWorkspace focuses a row by its id.
      className="conversation-row"
      data-conversation-id={item.id}
      current={selected === item.id}
      title={item.contactName}
      lead={<Avatar name={item.contactName} size="sm" />}
      sub={preview(item)}
      meta={facts(item)}
      trail={
        <time dateTime={item.updatedAt} title={formatDateTime(item.updatedAt, { zone: true })}>
          {clockTime(item.updatedAt)}
        </time>
      }
      onSelect={() => onSelect(item.id)}
    />
  );
  return (
    <section className="conversation-list" aria-label="Conversations">
      <PaneHandle
        className="list-handle"
        variable="--culpeo-list-w"
        storageKey="communications:list-width"
        min={280}
        max={560}
        initial={340}
        label="Resize conversation list"
        target={() => document.querySelector(".conversation-list")}
      />
      <ListPane title="Conversations" count={count || undefined}>
        {error && (
          <ErrorNotice retryLabel="Refresh conversations" onRetry={retry}>
            {error}
          </ErrorNotice>
        )}
        {loading && (
          // The suite's shape, in the pane the rows arrive in: `.fx-skel-row`
          // is a face, two lines and a chip, which is this row.
          <div className="queue-skeleton">
            <Loading label="Loading conversations">
              <SkeletonRows rows={6} />
            </Loading>
          </div>
        )}
        {!loading && !count && !error && (
          <EmptyState
            // The grammar picks the fox from this one fact: searching when a
            // filter matched nothing, asleep when the queue is simply clear.
            filtered={filtered}
            title={
              filtered
                ? "No matching conversations"
                : noInbox
                  ? "No inbox yet"
                  : view.view === "me"
                  ? "Nothing needs you"
                  : "You’re all caught up"
            }
            action={
              filtered ? (
                <button
                  className="fx-btn"
                  onClick={() => {
                    clearSearch();
                    change(CLEARED);
                  }}
                >
                  Clear filters
                </button>
              ) : (
                workspace.inboxes[0] && (
                  <a
                    className="fx-btn"
                    href={`/chat/${workspace.inboxes[0].slug}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open chat
                  </a>
                )
              )
            }
          >
            <p>
              {filtered
                ? "Try a different search, or clear your filters to see the whole queue."
                : noInbox
                  ? workspace.user.role === "admin"
                    ? "There is no channel yet. Add one in Channels and its conversations arrive here."
                    : "Nobody has added you to an inbox yet, so no conversation reaches you. Ask someone who can manage Culpeo to add you to one."
                  : "New visitor messages arrive here. Open the chat to start one yourself."}
            </p>
          </EmptyState>
        )}
        {/* No `roving`: the library's roving mode brings menu typeahead with
            it, and a single printable key is this screen's own vocabulary — j,
            k, e, r and n (InboxWorkspace's key handler). Every row is a button,
            so the tab order already reaches them all. */}
        {!!count && (
          <List label="Conversations" variant="dense">
            {groups.map((group) =>
              group.label ? (
                <ListGroup key={group.key} label={group.label} count={group.items.length}>
                  {group.items.map(row)}
                </ListGroup>
              ) : (
                group.items.map(row)
              ),
            )}
          </List>
        )}
        {more && (
          <button
            className="fx-btn load-more"
            onClick={loadMore}
            disabled={loadingMore}
          >
            {loadingMore ? "Loading…" : "Load more conversations"}
          </button>
        )}
      </ListPane>
    </section>
  );
}
