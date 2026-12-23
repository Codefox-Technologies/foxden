"use client";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Clock,
  Info,
  LockKeyhole,
  MessageSquare,
  UserRound,
} from "lucide-react";
import type {
  AiPolicy,
  ConversationDetail,
  StaffWorkspace,
} from "@/lib/client/types";
import { api, ApiError, errorMessage, returnToAgent, write } from "@/lib/client/api";
import { toastConversationChange, type ConversationChange } from "@/lib/client/commands";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { rankFuzzy } from "@/packages/brand/react/fuzzy";
import { useHistory, usePoll } from "@/lib/client/poll";
import { MessageHistory } from "./MessageHistory";
import { MessageComposer } from "./MessageComposer";
import { ConversationDetails } from "./ConversationDetails";
import { MakeWork, useConversationWork, WorkStrip } from "./ConversationWork";
import { PageStrip, useConversationPage, WriteUp } from "./ConversationPage";
import { AssistancePanel } from "./assistance/AssistancePanel";
import "./assistance/assistance.css";
import { reasonLabel, reasons } from "@/lib/ai/reasons";
import { ProductMark } from "@/packages/brand/react/Lockup";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Loading, SkeletonCard } from "@/packages/brand/react/Skeleton";
import { Avatar } from "@/packages/brand/react/Avatar";
import { TagInput } from "@/packages/brand/react/TagInput";
import { ReplyClock } from "./ReplyClock";
import { statusChip } from "./list-view";
import { MediumMarks } from "./ConversationList";
import { formatDateTime } from "@codefox/shared/format";
import { useConfirm } from "@/packages/brand/react/Dialog";
type TagList = { tags: { tag: string; conversations: number }[] };
// The conversation's tags in its head: type and press Enter to add one (the inbox's tags in use are offered), and
// the cross or Backspace takes one off. Each change is its own request; the tags shown are what was asked for until
// the server answers, then what it stored (lower-cased), and the poll's again once it catches up.
function ConversationTags({
  id,
  inboxId,
  tags,
  contactName,
  headers,
  changed,
}: {
  id: string;
  inboxId: string;
  tags: string[];
  contactName: string;
  headers: Record<string, string>;
  changed: () => void;
}) {
  const [shown, setShown] = useState<string[]>();
  const stored = tags.join("\n");
  useEffect(() => setShown(undefined), [stored]);
  const inUse = usePoll<TagList>(`/tags?inboxId=${encodeURIComponent(inboxId)}`, 0, headers, 60_000);
  const current = shown ?? tags;
  async function change(next: string[]) {
    const added = next.filter((tag) => !current.includes(tag));
    const removed = current.filter((tag) => !next.includes(tag));
    setShown(next);
    try {
      let answer: ConversationDetail | undefined;
      for (const tag of added) answer = await write<ConversationDetail>(`/conversations/${id}/tags`, { tag }, "POST", headers);
      for (const tag of removed) answer = await write<ConversationDetail>(`/conversations/${id}/tags?tag=${encodeURIComponent(tag)}`, undefined, "DELETE", headers);
      if (answer) setShown(answer.tags);
    } catch (error) {
      setShown(undefined);
      toastError(`${contactName}: the tag did not change.`, error);
    }
    changed();
  }
  return (
    <div className="thread-tags">
      <TagInput
        aria-label="Tags"
        size="sm"
        max={10}
        value={current}
        onValueChange={(next) => void change(next)}
        options={(inUse.data?.tags ?? []).map((item) => ({ value: item.tag, label: item.tag }))}
        placeholder={current.length ? "" : "Add a tag"}
        emptyText="Press Enter to add it."
      />
    </div>
  );
}
type OwnerAction = { label: string; run: () => void } | false | null | undefined | "";
type Teammate = { id: string; name: string; email: string };
// Past this many teammates the list grows a search box, the rule the suite's FilterPicker uses.
const SEARCH_PAST = 8;
// Who holds the conversation, as one control: the chip names the holder, and everything that changes the holder
// (or parks the conversation) sits one click behind it instead of in its own bar and banner.
function OwnerMenu({
  label,
  name,
  agent,
  note,
  pending,
  assign,
  request,
  actions,
}: {
  label: string;
  // The holder's own name, for their avatar; absent when nobody holds it.
  name?: string;
  agent: boolean;
  note?: string;
  pending: boolean;
  // Handing it to somebody: who can hold it (read as the menu opens, so a teammate disabled a minute ago is not
  // offered), who holds it now, and the change itself (`null` unassigns).
  assign: { load: () => Promise<Teammate[]>; holderId: string | null; userId: string; pick: (id: string | null, name?: string) => void };
  // Bumped by ⌘K's "Assign to…": open with the teammates ready to choose from.
  request?: number;
  actions: OwnerAction[];
}) {
  const [open, setOpen] = useState(false);
  const [teammates, setTeammates] = useState<Teammate[] | "error">();
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const toPeople = useRef(false);
  useEffect(() => {
    if (!request) return;
    toPeople.current = true;
    setOpen(true);
  }, [request]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setQuery("");
    assign.load().then(
      (people) => live && setTeammates(people),
      () => live && setTeammates("error"),
    );
    return () => {
      live = false;
    };
    // `assign` is rebuilt every render; the list is read once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (!open || !teammates || !toPeople.current) return;
    toPeople.current = false;
    root.current?.querySelector<HTMLElement>(".owner-search, .owner-person:not(:disabled)")?.focus();
  }, [open, teammates]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // A modal dialog on top (⌘K palette, shortcut sheet) owns this Escape.
      if (document.querySelector("dialog[open]")) return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const items = actions.filter(
    (item): item is { label: string; run: () => void } => !!item,
  );
  // "Assign to me" is its own row, first; the list is everybody else.
  const others = Array.isArray(teammates) ? teammates.filter((person) => person.id !== assign.userId) : [];
  const shown = rankFuzzy(query, others, (person) => [person.name, person.email]);
  const choose = (id: string | null, who?: string) => {
    setOpen(false);
    assign.pick(id, who);
  };
  // Up and down walk the rows, as in the suite's menus; Tab still works.
  const walk = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const stops = [...event.currentTarget.querySelectorAll<HTMLElement>("input, button:not(:disabled)")];
    if (!stops.length) return;
    event.preventDefault();
    const at = stops.indexOf(document.activeElement as HTMLElement);
    const next = at < 0 ? 0 : (at + (event.key === "ArrowDown" ? 1 : -1) + stops.length) % stops.length;
    stops[next]?.focus();
  };
  const row = (label: string, run: () => void) => (
    <button
      key={label}
      type="button"
      className="owner-menu-item"
      disabled={pending}
      onClick={() => {
        setOpen(false);
        run();
      }}
    >
      {label}
    </button>
  );
  return (
    <div className="owner-menu" ref={root}>
      <button
        ref={button}
        type="button"
        className="owner-chip"
        aria-expanded={open}
        aria-controls="owner-menu-panel"
        aria-label={`Owner: ${label}`}
        onClick={() => setOpen((value) => !value)}
      >
        {agent ? (
          <span className="owner-avatar owner-agent" aria-hidden="true">
            <ProductMark app="communications" size={16} className="brand-mark" />
          </span>
        ) : name ? (
          <Avatar name={name} size="sm" />
        ) : (
          <span className="owner-avatar owner-empty" aria-hidden="true">
            <UserRound size={14} />
          </span>
        )}
        <span className="owner-name">{label}</span>
        <ChevronDown className="owner-caret" size={14} aria-hidden="true" />
      </button>
      {open && (
        <div id="owner-menu-panel" className="owner-menu-panel" onKeyDown={walk}>
          {note && <p>{note}</p>}
          {assign.holderId !== assign.userId && row("Assign to me", () => assign.pick(assign.userId))}
          {others.length > SEARCH_PAST && (
            <input
              className="fx-filter-search owner-search"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                const first = shown.find((person) => person.id !== assign.holderId);
                if (event.key === "Enter" && first) choose(first.id, first.name);
              }}
              placeholder="Find a teammate"
              aria-label="Find a teammate"
              autoComplete="off"
              spellCheck={false}
            />
          )}
          <div className="owner-people" role="group" aria-label="Assign to a teammate">
            {teammates === undefined && <span className="owner-menu-status">Loading teammates…</span>}
            {teammates === "error" && <span className="owner-menu-status">Teammates did not load. Close and open this menu to try again.</span>}
            {Array.isArray(teammates) && !others.length && (
              <span className="owner-menu-status">Nobody else can see this inbox.</span>
            )}
            {!!others.length && !shown.length && <span className="owner-menu-status">Nobody matches “{query.trim()}”.</span>}
            {shown.map((person) => {
              const held = person.id === assign.holderId;
              return (
                <button
                  key={person.id}
                  type="button"
                  className="owner-menu-item owner-person"
                  title={person.email}
                  aria-current={held || undefined}
                  disabled={pending || held}
                  onClick={() => choose(person.id, person.name)}
                >
                  <Avatar name={person.name} size="xs" />
                  <span className="owner-person-name">{person.name}</span>
                  {held && (
                    <span className="owner-person-held">
                      <Check size={13} aria-hidden="true" /> Assigned
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {assign.holderId && row("Unassign", () => assign.pick(null))}
          {items.map((item) => row(item.label, item.run))}
        </div>
      )}
    </div>
  );
}
export function ConversationThread({
  id,
  workspace,
  back,
  updated,
  now,
  pickOwner,
}: {
  id: string;
  workspace: StaffWorkspace;
  back: () => void;
  updated: () => void;
  // Bumped by ⌘K's "Assign to…", which opens the owner menu on its teammates.
  pickOwner?: number;
  // The inbox's one ticking clock (InboxWorkspace), so the reply clock here and
  // the wait gauge in this conversation's row read the same instant.
  now: number;
}) {
  const [refresh, setRefresh] = useState(0);
  const [audience, setAudience] = useState<"outgoing" | "note">("outgoing");
  const [policyRefresh, setPolicyRefresh] = useState(0);
  const [context, setContext] = useState(false);
  const [pending, setPending] = useState(false);
  const [written, setWritten] = useState<ConversationDetail>();
  const headers = { "X-Communications-User": workspace.user.id };
  const confirm = useConfirm();
  const work = useConversationWork(id, headers);
  const [reply, setReply] = useState<{ text: string; n: number } | null>(null);
  // A visitor's right to have their data deleted: everything Culpeo holds about them, in every inbox, at once.
  async function eraseVisitor() {
    if (!data) return;
    const ok = await confirm({
      title: `Delete ${data.contactName}'s data?`,
      message: "Their contact details and every conversation they had are deleted, in every inbox, with each message, image, note and tag. This cannot be undone. Emails already sent, Slack threads already posted and pages written up in Documents are not reached.",
      confirmLabel: "Delete their data",
    });
    if (!ok) return;
    try {
      const done = await write<{ conversations: number }>(`/conversations/${id}/visitor`, undefined, "DELETE", headers);
      toast(`${data.contactName}'s data is deleted (${done.conversations === 1 ? "1 conversation" : `${done.conversations} conversations`}).`);
      setContext(false);
      back();
      updated();
    } catch (error) {
      toastError("Could not delete the visitor's data", error);
    }
  }
  const path = `/conversations/${id}`;
  const result = usePoll<ConversationDetail>(path, refresh, headers);
  const inaccessible =
    result.error instanceof ApiError &&
    [401, 403, 404].includes(result.error.status);
  const data = inaccessible
    ? undefined
    : written && (!result.data || written.version > result.data.version)
      ? written
      : result.data;
  const writtenUp = useConversationPage(id, data?.version ?? 0, headers);
  const history = useHistory(path, data, headers);
  // A mention notifies only people who can see this inbox (`notifyMentions`), so only they are offered: anyone else
  // would read as told and never hear of it.
  const inboxId = data?.inboxId;
  const [mentionable, setMentionable] = useState<Teammate[]>([]);
  useEffect(() => {
    if (!inboxId) return;
    let live = true;
    api<Teammate[]>(`/inboxes/${inboxId}/assignees`, { headers }).then(
      (people) => live && setMentionable(people),
      () => live && setMentionable([]),
    );
    return () => {
      live = false;
    };
    // `headers` is rebuilt every render; the list is read once per inbox.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inboxId]);
  const policy = usePoll<AiPolicy>(
    data ? `/inboxes/${data.inboxId}/ai-policy` : null,
    policyRefresh,
    headers,
  );
  const reload = () => {
    setRefresh((n) => n + 1);
    updated();
  };
  // Either way it answers with a toast: the change, with its Undo, or the refusal (a 409 when a teammate moved it on).
  // The menu that ran it has closed by then, and the thread's refresh is the poll's to report (usePoll).
  async function mutate(
    request: () => Promise<ConversationDetail>,
    answer: (next: ConversationDetail) => void,
    refused?: (error: unknown) => void,
  ) {
    if (!data || pending) return;
    setPending(true);
    try {
      const next = await request();
      setWritten(next);
      reload();
      answer(next);
    } catch (error) {
      if (refused) refused(error);
      else toastError(`${data.contactName}: that change did not go through.`, error);
      reload();
    } finally {
      setPending(false);
    }
  }
  const patch = (change: ConversationChange, said: string, refused?: (error: unknown) => void) => {
    const before = data!;
    return mutate(
      () =>
        write<ConversationDetail>(
          path,
          { expectedVersion: before.version, ...change },
          "PATCH",
          headers,
        ),
      (next) => toastConversationChange(before, next, change, said, headers, reload),
      refused,
    );
  };
  // A change of holder answers in a toast either way: "Jordan Lee: assigned to Lena Ortiz.", with Undo, or why not
  // (a 409 when somebody moved it first).
  const assignTo = (assigneeId: string | null, who?: string) =>
    patch(
      { assigneeId },
      assigneeId === null ? "unassigned" : assigneeId === workspace.user.id ? "assigned to you" : `assigned to ${who}`,
      (error) => toastError(`${data!.contactName} was not reassigned.`, error),
    );
  // The agent never answers an email, so there is nothing to hand back (`returnToAgent`).
  const auto = policy.data?.mode === "auto" && data?.channel !== "email";
  const agentHeld = auto && data?.handledBy === "agent";
  const inboxName = workspace.inboxes.find(
    (item) => item.id === data?.inboxId,
  )?.name;
  const handBack = () =>
    mutate(
      () => returnToAgent<ConversationDetail>(id, data!.version, headers),
      (next) => toast(`${next.contactName}: back with the agent.`),
    );
  if (!data)
    return (
      <section className="thread">
        <button className="fx-btn fx-btn-ghost mobile-back" onClick={back}>
          <ArrowLeft size={17} /> Back to conversations
        </button>
        {result.error ? (
          <EmptyState
            moment={result.error instanceof ApiError && result.error.status === 404 ? "notFound" : "error"}
            title="Conversation unavailable"
          >
            <p>
              {result.error instanceof ApiError && result.error.status === 404
                ? "This conversation may have been removed, or you may no longer have access."
                : errorMessage(result.error)}
            </p>
            <button className="fx-btn" onClick={reload}>
              Try again
            </button>
          </EmptyState>
        ) : (
          // Three blocks of text where three messages are about to be, from
          // the suite's shapes (`.fx-skel*`), so the pane does not jump when
          // the history lands.
          <div className="thread-skeleton">
            <Loading label="Loading conversation">
              <div className="fx-skel-stack">
                <SkeletonCard lines={3} />
                <SkeletonCard lines={5} />
                <SkeletonCard lines={2} />
              </div>
            </Loading>
          </div>
        )}
      </section>
    );
  return (
    <>
      <section
        className="thread"
        aria-label={`Conversation with ${data.contactName}`}
      >
        <header className="thread-head">
          {/* Below the shell's 900px the thread is the whole screen, so this
              is the only way back to the list other than the browser's own. */}
          <button
            className="fx-btn fx-btn-ghost mobile-back"
            aria-label="Back to conversations"
            title="Back to conversations"
            onClick={back}
          >
            <ArrowLeft size={18} />
          </button>
          <div className="thread-title">
            <h2>{data.contactName}</h2>
            <p>
              {inboxName}
              <MediumMarks item={data} />
              <span className={statusChip(data.status)}>{data.status}</span>
            </p>
            <ConversationTags
              id={id}
              inboxId={data.inboxId}
              tags={data.tags}
              contactName={data.contactName}
              headers={headers}
              changed={reload}
            />
          </div>
          <div className="thread-actions">
            <OwnerMenu
              label={
                agentHeld
                  ? "Agent"
                  : data.assigneeId === workspace.user.id
                    ? "You"
                    : (data.assigneeName ?? "Unassigned")
              }
              name={agentHeld ? undefined : (data.assigneeName ?? undefined)}
              agent={agentHeld}
              note={
                auto
                  ? agentHeld
                    ? "The agent is handling this. Reply, assign or change status to take over."
                    : "You're handling this; the agent is paused."
                  : undefined
              }
              pending={pending}
              assign={{
                load: () => api<Teammate[]>(`/inboxes/${data.inboxId}/assignees`, { headers }),
                holderId: data.assigneeId,
                userId: workspace.user.id,
                pick: assignTo,
              }}
              request={pickOwner}
              actions={[
                auto &&
                  !agentHeld && {
                    label: "Return to agent",
                    run: handBack,
                  },
              ]}
            />
            {/* A status, so it sits with Resolve rather than behind the owner chip. */}
            {data.status === "open" && (
              <button
                className="waiting-button"
                title="Waiting on the visitor"
                aria-label="Set waiting"
                disabled={pending}
                onClick={() => patch({ status: "waiting" }, "set waiting")}
              >
                <Clock size={15} aria-hidden="true" />
                <span>Set waiting</span>
              </button>
            )}
            <button
              className="resolve-button"
              aria-pressed={data.status === "resolved"}
              title={data.status === "resolved" ? "Reopen this conversation" : "Mark as resolved"}
              disabled={pending}
              onClick={() =>
                data.status === "resolved"
                  ? patch({ status: "open" }, "reopened")
                  : patch({ status: "resolved" }, "resolved")
              }
            >
              <span className="resolve-check" aria-hidden="true">
                <Check size={13} strokeWidth={3} />
              </span>
              {data.status === "resolved" ? "Resolved" : "Resolve"}
            </button>
            <button
              className="fx-btn fx-btn-ghost context-toggle"
              aria-label="Open context"
              onClick={() => setContext(true)}
            >
              <Info size={19} />
            </button>
          </div>
        </header>
        {/*
         * `waitingSince` is the only anchor: the row's gauge reads the same timestamp, so the two
         * cannot disagree.
         */}
        {data.status !== "resolved" && (
          <ReplyClock
            since={data.waitingSince}
            now={now}
            who={data.contactName.split(" ")[0] || data.contactName}
          />
        )}
        <MessageHistory
          {...history}
          older={history.cursor}
          userId={workspace.user.id}
        />
        <div className="compose-area">
          {data.handoffs.length > 0 && (
            <ul className="handoff-list" aria-label="Handed to people">
              {data.handoffs.map((handoff) => (
                <li
                  key={`${handoff.createdAt}:${handoff.reason}`}
                  title={reasons[handoff.reason]}
                >
                  Handed to people: {reasonLabel(handoff.reason)} ·{" "}
                  <time
                    dateTime={handoff.createdAt}
                    title={formatDateTime(handoff.createdAt, { zone: true })}
                  >
                    {new Date(handoff.createdAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </time>
                </li>
              ))}
            </ul>
          )}
          <PageStrip page={writtenUp.view?.page ?? null} inboxId={data.inboxId} manages={workspace.user.role === "admin"} />
          <WorkStrip
            conversationId={id}
            contactName={data.contactName}
            subject={data.subject}
            items={work.view?.items ?? []}
            headers={headers}
            reload={work.reload}
            reply={(text) => {
              setAudience("outgoing");
              setReply({ text, n: Date.now() });
            }}
          />
          <div
            className="audience-tabs"
            role="group"
            aria-label="Message audience"
          >
            <button
              className="fx-btn fx-btn-ghost"
              aria-pressed={audience === "outgoing"}
              onClick={() => setAudience("outgoing")}
            >
              <MessageSquare size={15} /> Reply
            </button>
            <button
              className="fx-btn fx-btn-ghost"
              aria-pressed={audience === "note"}
              onClick={() => setAudience("note")}
            >
              <LockKeyhole size={15} /> Internal note
            </button>
            {writtenUp.view?.offer && <WriteUp conversationId={id} headers={headers} made={writtenUp.reload} />}
            {work.view?.linked && (
              <MakeWork
                conversationId={id}
                subject={data.subject}
                words={history.messages.findLast((message) => message.kind === "incoming")?.body ?? ""}
                headers={headers}
                made={work.reload}
              />
            )}
          </div>
          <MessageComposer
            key={`communications:staff:${workspace.user.id}:${id}:${audience}`}
            draftKey={`communications:staff:${workspace.user.id}:${id}:${audience}`}
            audience={audience}
            userId={workspace.user.id}
            callHref={data.callUrl}
            reachesNobody={data.replyReachesNobody}
            byEmail={data.channel === "email"}
            mentions={[
              ...mentionable
                .filter((colleague) => colleague.id !== workspace.user.id)
                .map((colleague) => ({
                  id: colleague.id,
                  name: colleague.name,
                  kind: "teammate" as const,
                  detail: "Teammate",
                })),
              // A note is for the team, so it can also point at the contact.
              ...(audience === "note"
                ? [
                    {
                      id: `contact:${data.contactEmail ?? data.contactName}`,
                      name: data.contactName,
                      kind: "contact" as const,
                      detail: data.contactEmail ?? "Contact",
                    },
                  ]
                : []),
            ]}
            assistance={
              audience === "outgoing"
                ? (useDraft, trigger) => (
                    <AssistancePanel
                      kind="reply"
                      conversation={data}
                      userId={workspace.user.id}
                      policy={policy.data}
                      useDraft={useDraft}
                      trigger={trigger}
                      messages={history.messages}
                      updated={() => setPolicyRefresh((n) => n + 1)}
                    />
                  )
                : undefined
            }
            version={data.version}
            disabled={pending}
            prefill={reply}
            onPrefillApplied={() => setReply(null)}
            send={async (intent) => {
              setPending(true);
              try {
                setWritten(
                  await write<ConversationDetail>(
                    `${path}/messages`,
                    {
                      ...intent,
                      kind: audience,
                    },
                    "POST",
                    headers,
                  ),
                );
                reload();
                work.reload();
              } catch (error) {
                // The composer keeps the draft and says why inline; the toast is the suite's signal that it failed.
                toastError(audience === "note" ? "Could not add the note" : "Could not send the reply", error);
                throw error;
              } finally {
                setPending(false);
              }
            }}
          />
        </div>
      </section>
      <ConversationDetails
        conversation={data}
        policy={policy.data}
        summary={
          <AssistancePanel
            kind="summary"
            conversation={data}
            userId={workspace.user.id}
            policy={policy.data}
            messages={history.messages}
            updated={() => setPolicyRefresh((n) => n + 1)}
          />
        }
        userId={workspace.user.id}
        erase={workspace.user.role === "admin" ? eraseVisitor : undefined}
        open={context}
        close={() => setContext(false)}
      />
    </>
  );
}
