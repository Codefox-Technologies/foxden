"use client";
import { useEffect, useRef, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  Filter,
  Group,
  Inbox,
  Link2,
  MessageSquareReply,
  MessagesSquare,
  NotebookPen,
  Search,
  SlidersHorizontal,
  ArrowDownUp,
  Users,
  X,
} from "lucide-react";
import type {
  AiPolicy,
  ConversationDetail,
  ConversationSummary,
  StaffWorkspace,
} from "@/lib/client/types";
import { loginPathWithReturn } from "@codefox/shared/auth/return-path.ts";
import { api, ApiError, errorMessage, write } from "@/lib/client/api";
import { conversationCommands, toastConversationChange, type ConversationCommandId } from "@/lib/client/commands";
import { rankFuzzy } from "@/packages/brand/react/fuzzy";
import { matchShortcut, step } from "@/lib/client/shortcuts";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { usePoll } from "@/lib/client/poll";
import { AppShell, copyLink } from "./AppShell";
import { ConversationList } from "./ConversationList";
import { ConversationThread } from "./ConversationThread";
import { AiPolicyDialog } from "./assistance/AiPolicyDialog";
import { AI_BLOCKED_WORDS, canOpenAiSettings } from "@/lib/ai/reasons";
import { WorkspaceGate } from "./WorkspaceGate";
import "./assistance/assistance.css";
import { clockTime } from "@codefox/shared/format";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { SearchField } from "./SearchField";
import { ListFilters } from "./ListFilters";
import type { PaletteCommand } from "./CommandPalette";
import {
  activeChips,
  ASSIGNED,
  CLEARED,
  GROUPS,
  HANDLED,
  SORTS,
  STATUSES,
  UPDATED,
  WAITED,
  groupRows,
  listPath,
  readListView,
  visibleRows,
  writeListView,
  type ListView,
} from "./list-view";
type Page = { items: ConversationSummary[]; nextCursor: string | null };
export function InboxWorkspace() {
  return (
    <WorkspaceGate>
      {(workspace) => <InboxSession key={workspace.user.id} workspace={workspace} />}
    </WorkspaceGate>
  );
}
function InboxSession({ workspace }: { workspace: StaffWorkspace }) {
  const query = useSearchParams();
  const router = useRouter();
  const selected = query.get("conversation");
  const [refresh, setRefresh] = useState(0);
  const headers = { "X-Communications-User": workspace.user.id };
  const [search, setSearch] = useState("");
  // View, filters, sort and group live in the URL so a reload or a shared link
  // shows the same list; search stays local so typing does not rewrite history.
  const parsed = readListView(new URLSearchParams(query.toString()));
  const view: ListView = {
    ...parsed,
    inbox: workspace.inboxes.some((item) => item.id === parsed.inbox)
      ? parsed.inbox
      : "",
  };
  const inbox = view.inbox;
  const change = (patch: Partial<ListView>) => {
    const params = writeListView(
      { ...view, ...patch },
      new URLSearchParams(query.toString()),
    );
    router.replace(`/inbox${`${params}` ? `?${params}` : ""}`, {
      scroll: false,
    });
  };
  const setInbox = (id: string) => change({ inbox: id });
  // Ticks the "waiting" ages and the waited-over filter without a refetch.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const [settings, setSettings] = useState(false);
  // ⌘K's "Assign to…" bumps this, and the open thread's owner menu opens on its teammates.
  const [ownerRequest, setOwnerRequest] = useState(0);
  const [policyRefresh, setPolicyRefresh] = useState(0);
  const policyInbox =
    inbox || (workspace.inboxes.length === 1 ? workspace.inboxes[0].id : "");
  const policy = usePoll<AiPolicy>(
    policyInbox ? `/inboxes/${policyInbox}/ai-policy` : null,
    policyRefresh,
    headers,
  );
  const [more, setMore] = useState<{
    path: string;
    items: ConversationSummary[];
    cursor: string | null;
  }>();
  const [loadingMore, setLoadingMore] = useState(false);

  const path = listPath(view, search);
  const queue = usePoll<Page>(path, refresh, headers);
  // The Tag facet's choices. Slower than the queue: a new tag is rare, and a thread's own change bumps `refresh`.
  const tagsInUse = usePoll<{ tags: { tag: string; conversations: number }[] }>(
    `/tags${inbox ? `?inboxId=${encodeURIComponent(inbox)}` : ""}`,
    refresh,
    headers,
    30_000,
  );
  useEffect(() => {
    // A full navigation, never the client router: with Codefox on, /login answers with a redirect to
    // /api/auth/codefox/start, and a router (RSC) fetch of that would run the start route (minting a state
    // cookie that clobbers the real sign-in's) and then trip over CORS at Admin. The page the person was on
    // rides along as `next`, so a deep link survives sign-in.
    if (queue.error instanceof ApiError && queue.error.status === 401) {
      location.assign(loginPathWithReturn(`${location.pathname}${location.search}`));
    }
  }, [queue.error]);
  // Every server filter and the sort are part of the list path, so a change
  // resets the loaded pages (a cursor is only valid under its own sort).
  const extra = more?.path === path ? more : undefined;
  const items = [
    ...(queue.data?.items ?? []),
    ...(extra?.items.filter(
      (item) => !queue.data?.items.some((first) => first.id === item.id),
    ) ?? []),
  ];
  const cursor = extra ? extra.cursor : queue.data?.nextCursor;
  // The rows loaded under the current filters before any search, kept while
  // a search runs. The server search matches literally, so "aidn" finds
  // nothing there; fuzzy matches from this pool fill the list and the
  // search suggestions instead of an empty state.
  const basePath = listPath(view, "");
  const [pool, setPool] = useState<{ path: string; items: ConversationSummary[] }>();
  const loaded = queue.data;
  useEffect(() => {
    if (search.trim() || !loaded) return;
    setPool({ path: basePath, items: [...loaded.items, ...(extra?.items ?? [])] });
  }, [search, loaded, extra, basePath]);
  const known = pool?.path === basePath ? pool.items : [];
  const term = search.trim();
  const listed = term
    ? [
        ...items,
        ...rankFuzzy(term, known, (item) => [
          item.contactName,
          item.subject,
          item.contactEmail ?? "",
        ]).filter((item) => !items.some((row) => row.id === item.id)),
      ]
    : items;
  // "Waiting longer than" has no server parameter, so it narrows the loaded
  // rows; grouping reorders them, and `ordered` is the order j/k steps.
  const groups = groupRows(
    visibleRows(listed, view, now),
    view.group,
    workspace,
  );
  const ordered = groups.flatMap((group) => group.items);
  // Canon §10: a head sentence agrees with its figures. Every number below is
  // counted off `ordered` — the rows the list actually draws, after the server
  // filters, the waiting window and the fuzzy search — so the band cannot
  // claim a queue the list is not showing.
  const shown = ordered.length;
  const unresolved = ordered.filter((item) => item.status !== "resolved").length;
  const needsMe = ordered.filter((item) => item.needsMe).length;
  const queueSentence = shown
    ? `${shown} conversation${shown === 1 ? "" : "s"} shown, ${unresolved} not resolved, ${needsMe} ${needsMe === 1 ? "needs" : "need"} you`
    : "No conversations shown";
  const inboxName = workspace.inboxes.find((item) => item.id === inbox)?.name ?? "every channel";
  // What the agent is doing to this queue, under the sentence rather than in a
  // block of its own inside the list: it is a fact about the inbox, not about
  // any one conversation, and it used to vanish the moment one was opened.
  const headMeta = [
    ...(policyInbox && policy.data && !policy.data.aiBlocked
      ? [
          {
            key: "agent",
            label:
              policy.data.mode === "off"
                ? "AI is off."
                : policy.data.mode === "draft"
                  ? "Draft assistance enabled."
                  : `Auto · ${policy.data.autoStatus} · ${policy.data.autoUsedToday} of ${policy.data.autoDailyLimit} agent replies today (UTC).`,
          },
        ]
      : []),
    ...(policyInbox && policy.data?.aiBlocked
      ? [
          {
            key: "provider",
            label: (
              <>
                {AI_BLOCKED_WORDS[policy.data.aiBlocked]}
                {policy.data.adminUsageUrl && (
                  <>
                    {" "}
                    <a href={policy.data.adminUsageUrl} target="_blank" rel="noreferrer">
                      Open Admin → AI
                    </a>
                  </>
                )}
              </>
            ),
          },
        ]
      : []),
  ];
  const openConversation = (id: string) => {
    const params = new URLSearchParams(query.toString());
    params.set("conversation", id);
    router.push(`/inbox?${params}`, { scroll: false });
  };
  // Opening pushes, so the browser's back button closes the conversation.
  // Closing replaces rather than pushing, or the two disagree: below 900px the
  // thread is the whole screen, and pressing its Back and then the browser's
  // used to reopen the conversation that had just been closed.
  const closeConversation = () => {
    const params = new URLSearchParams(query.toString());
    params.delete("conversation");
    router.replace(`/inbox${`${params}` ? `?${params}` : ""}`, { scroll: false });
  };

  // Reads the conversation fresh and applies the change only if it is still
  // one the PATCH route accepts and that changes something.
  // `target` is the row the keyboard is on, when that is not the open one.
  async function runAction(id: ConversationCommandId, target = selected) {
    if (!target) return void toast("Open a conversation first.");
    try {
      const current = await api<ConversationDetail>(
        `/conversations/${target}`,
        { headers },
      );
      const command = conversationCommands(current, workspace.user).find(
        (item) => item.id === id,
      );
      if (!command)
        return void toast(
          id === "assign"
            ? "Already assigned to you."
            : id === "resolve"
              ? "Already resolved."
              : "That change no longer applies.",
        );
      const next = await write<ConversationDetail>(
        `/conversations/${target}`,
        { expectedVersion: current.version, ...command.change },
        "PATCH",
        headers,
      );
      toastConversationChange(
        current,
        next,
        command.change,
        {
          assign: "assigned to you",
          resolve: "resolved",
          reopen: "reopened",
          waiting: "set waiting",
        }[id],
        headers,
        () => setRefresh((n) => n + 1),
      );
    } catch (error) {
      toastError("That change did not go through.", error);
    }
    setRefresh((n) => n + 1);
  }

  // The keyboard handler reads the latest render through a ref, so the
  // listener is attached once.
  const keys = useRef({ items: ordered, selected, runAction });
  keys.current = { items: ordered, selected, runAction };
  useEffect(() => {
    // ⌘K, ?, /, [ and the g jumps are the suite's (AppShell); these are the list's.
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || document.querySelector("dialog[open]")) return;
      const action = matchShortcut(event);
      if (!action) return;
      const { items, selected, runAction } = keys.current;
      const active = document.activeElement;
      if (action === "next" || action === "previous") {
        // Arrows keep scrolling the page; they step the list only from the
        // list itself. j and k work from anywhere.
        if (
          event.key.startsWith("Arrow") &&
          !active?.closest(".conversation-list")
        )
          return;
        const current =
          active instanceof HTMLElement && active.dataset.conversationId
            ? active.dataset.conversationId
            : selected;
        const next = step(
          items.map((item) => item.id),
          current,
          action === "next" ? 1 : -1,
        );
        if (!next) return;
        event.preventDefault();
        document
          .querySelector<HTMLElement>(
            `[data-conversation-id="${CSS.escape(next)}"]`,
          )
          ?.focus();
        return;
      }
      event.preventDefault();
      // e acts on the row the keyboard is on, falling back to the open
      // conversation, so the change lands where the user is looking.
      const target =
        (active instanceof HTMLElement && active.dataset.conversationId) ||
        selected;
      if (action === "resolve") void runAction("resolve", target);
      else if (action === "reply") focusComposer("outgoing");
      else if (action === "note") focusComposer("note");
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  async function loadMore() {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await api<Page>(
        `${path}&cursor=${encodeURIComponent(cursor)}`,
        { headers },
      );
      setMore((previous) => ({
        path,
        items: [
          ...(previous?.path === path ? previous.items : []),
          ...page.items,
        ],
        cursor: page.nextCursor,
      }));
    } catch (error) {
      // From the foot of the list, where the list's own notice (at its head) is out of sight.
      toastError("More conversations did not load.", error);
    } finally {
      setLoadingMore(false);
    }
  }
  // What the ⌘K palette can do here beyond the shell's pages and general
  // commands: the open conversation, every view, filter, sort and grouping
  // the filter panel offers, and switching inbox. A filter already on reads
  // "on" and turning it off is the same command, like pressing its pill.
  const later = (run: () => void) => () => requestAnimationFrame(run);
  const at = selected ? ordered.findIndex((item) => item.id === selected) : -1;
  const open = selected ? ordered[at] : undefined;
  const neighbour = (delta: 1 | -1) => {
    const id = step(ordered.map((item) => item.id), selected, delta);
    if (id && id !== selected) openConversation(id);
  };
  const filter = (
    key: "assigned" | "status" | "handled" | "updated" | "waited",
    title: string,
    options: readonly { value: string; label: string }[],
  ): PaletteCommand[] =>
    options.map((option) => ({
      id: `view:${key}:${option.value}`,
      group: "View",
      label: `${title}: ${option.label}`,
      hint: view[key] === option.value ? "On, choose to clear" : undefined,
      icon: Filter,
      search: ["filter", option.value],
      run: () => change({ [key]: view[key] === option.value ? "" : option.value }),
    }));
  const paletteCommands: PaletteCommand[] = [
    ...(selected && workspace.user.status === "active"
      ? [
          {
            id: "conversation:assign-to",
            group: "Conversation" as const,
            label: "Assign to…",
            hint: open?.contactName,
            icon: Users,
            search: ["assign hand over teammate owner reassign"],
            run: later(() => setOwnerRequest((n) => n + 1)),
          },
        ]
      : []),
    ...(selected
      ? [
          {
            id: "conversation:reply",
            group: "Conversation" as const,
            label: "Write a reply",
            hint: open?.contactName,
            icon: MessageSquareReply,
            keys: ["r"],
            search: ["respond answer message"],
            run: later(() => focusComposer("outgoing")),
          },
          {
            id: "conversation:note",
            group: "Conversation" as const,
            label: "Write an internal note",
            hint: open?.contactName,
            icon: NotebookPen,
            keys: ["n"],
            search: ["comment private team mention"],
            run: later(() => focusComposer("note")),
          },
          {
            id: "conversation:copy",
            group: "Conversation" as const,
            label: "Copy link to conversation",
            hint: open?.contactName,
            icon: Link2,
            search: ["share url clipboard"],
            run: () => void copyLink(`/inbox?conversation=${encodeURIComponent(selected)}`, "the conversation"),
          },
          ...(at < ordered.length - 1
            ? [{ id: "conversation:next", group: "Conversation" as const, label: "Open next conversation", icon: ArrowDown, keys: ["j"], search: ["down below"], run: () => neighbour(1) }]
            : []),
          ...(at > 0
            ? [{ id: "conversation:previous", group: "Conversation" as const, label: "Open previous conversation", icon: ArrowUp, keys: ["k"], search: ["up above"], run: () => neighbour(-1) }]
            : []),
          {
            id: "conversation:close",
            group: "Conversation" as const,
            label: "Close conversation",
            hint: open?.contactName,
            icon: X,
            search: ["back dismiss deselect"],
            run: closeConversation,
          },
        ]
      : []),
    {
      id: "view:search",
      group: "View",
      label: "Search the list",
      icon: Search,
      keys: ["/"],
      search: ["find filter people chats"],
      run: later(() => document.getElementById("conversation-search")?.focus()),
    },
    {
      id: "view:me",
      group: "View",
      label: view.view === "me" ? "Show all conversations" : "Show what needs me",
      icon: Inbox,
      search: ["view needs me all mine"],
      run: () => change({ view: view.view === "me" ? "all" : "me" }),
    },
    ...filter("assigned", "Assignee", ASSIGNED),
    ...filter("status", "Status", STATUSES),
    ...filter("handled", "Handled by", HANDLED),
    ...filter("updated", "Updated", UPDATED),
    ...filter("waited", "Waiting", WAITED),
    ...SORTS.map((option) => ({
      id: `view:sort:${option.value}`,
      group: "View" as const,
      label: `Sort by ${option.label.toLowerCase()}`,
      hint: view.sort === option.value ? "Current sort" : undefined,
      icon: ArrowDownUp,
      search: ["sort order"],
      run: () => change({ sort: option.value }),
    })),
    ...GROUPS.map((option) => ({
      id: `view:group:${option.value || "none"}`,
      group: "View" as const,
      label: option.value ? `Group by ${option.label.toLowerCase()}` : "Stop grouping",
      hint: view.group === option.value ? "Current grouping" : undefined,
      icon: Group,
      search: ["group ungroup"],
      run: () => change({ group: option.value }),
    })),
    ...(activeChips(view, workspace).length
      ? [{ id: "view:clear", group: "View" as const, label: "Clear all filters", icon: X, search: ["reset remove filters"], run: () => change(CLEARED) }]
      : []),
    ...(canOpenAiSettings(workspace.user.role, policy.data)
      ? [{ id: "view:ai-settings", group: "View" as const, label: "AI settings", hint: workspace.inboxes.find((i) => i.id === policyInbox)?.name, icon: SlidersHorizontal, search: ["assistance agent policy model draft auto"], run: later(() => setSettings(true)) }]
      : []),
    ...(workspace.inboxes.length > 1
      ? [...(inbox ? [{ id: "", name: "All inboxes" }] : []), ...workspace.inboxes.filter((item) => item.id !== inbox)].map((item) => ({
          id: `inbox:${item.id || "all"}`,
          group: "Inboxes" as const,
          label: item.id ? `Switch to ${item.name}` : "Show all inboxes",
          icon: Inbox,
          search: ["switch inbox"],
          run: () => setInbox(item.id),
        }))
      : []),
  ];

  return (
    <AppShell
      workspace={workspace}
      palette={{
        items: ordered,
        selected,
        openConversation,
        runAction: (id) => void runAction(id),
        commands: paletteCommands,
      }}
    >
      <div className={`inbox-page ${selected ? "has-selection" : ""}`}>
        {/* The workspace composition (den canon v9, §4.1): the head only, the
            primary action left in the task region — the thread's own Resolve.
            One band carries the page's name, what the list counts, how fresh
            that is, and everything that changes it. The title's colour and the
            wash under it are the band's, never hand-written here. */}
        <HeadBand composition="workspace">
          <PageHeader
            title="Inbox"
            description={queueSentence}
            meta={headMeta}
            actions={
              canOpenAiSettings(workspace.user.role, policy.data) ? (
                <button className="fx-btn fx-btn-sm" onClick={() => setSettings(true)}>
                  AI settings
                </button>
              ) : undefined
            }
          />
          <ScopeLine
            icon={<Inbox size={14} aria-hidden="true" />}
            scope={workspace.organisationName}
          >
            {`, ${inbox ? inboxName : workspace.inboxes.length ? "every channel" : workspace.user.role === "admin" ? "no channel yet" : "no inbox for you yet"} · live at ${clockTime(now)} · a reply is due within an hour of the visitor's message, and past four hours it is a breach`}
          </ScopeLine>
          <ToolbarBand label="Find conversations">
            <SearchField
              workspace={workspace}
              items={term && known.length ? known : items}
              search={search}
              setSearch={setSearch}
              onSelect={openConversation}
            />
            <ListFilters workspace={workspace} view={view} change={change} tags={tagsInUse.data?.tags ?? []} />
          </ToolbarBand>
          {policyInbox && policy.error && !policy.data ? (
            <p role="alert" className="error">
              {errorMessage(policy.error)}
            </p>
          ) : null}
        </HeadBand>
        <div className="inbox-workspace">
        <ConversationList
          workspace={workspace}
          groups={groups}
          selected={selected}
          onSelect={openConversation}
          view={view}
          change={change}
          searching={!!term}
          clearSearch={() => setSearch("")}
          now={now}
          loading={!queue.data && !queue.error}
          // Only before the first answer; a refresh that fails after it is the poll's toast (usePoll).
          error={queue.error && !queue.data ? errorMessage(queue.error) : ""}
          retry={() => setRefresh((n) => n + 1)}
          more={!!cursor}
          loadMore={loadMore}
          loadingMore={loadingMore}
        />
        {selected ? (
          <ConversationThread
            key={`${workspace.user.id}:${selected}`}
            id={selected}
            workspace={workspace}
            back={closeConversation}
            updated={() => setRefresh((n) => n + 1)}
            now={now}
            pickOwner={ownerRequest}
          />
        ) : (
          <section className="thread no-selection">
            <EmptyState
              icon={MessagesSquare}
              // The one fox here placed by gesture rather than by moment
              // (fox-moments.ts), because no moment is honest: `ordered` is
              // counted after the filters and the fuzzy search, so this pane
              // cannot tell an empty queue (`empty`) from a filter that
              // matched nothing (`noMatches`). `look-back` glances at the
              // list the copy sends you to, and the grammar has no word for
              // that.
              fox={queue.data && !queue.error && ordered.length === 0 ? "look-back" : undefined}
              title={
                queue.data && !queue.error && ordered.length === 0
                  ? "No conversations to open"
                  : "Choose a conversation"
              }
            >
              <p>
                {queue.data && !queue.error && ordered.length === 0
                  ? "New messages will appear in the queue. Open chat to start a conversation, or adjust any active filters."
                  : "Read its history, take ownership and reply to the visitor."}
              </p>
            </EmptyState>
          </section>
        )}
        </div>
      </div>
      {settings && policy.data && (
        <AiPolicyDialog
          key={policyInbox}
          policy={policy.data}
          inboxName={
            workspace.inboxes.find((i) => i.id === policyInbox)?.name ??
            "Selected"
          }
          userId={workspace.user.id}
          close={() => setSettings(false)}
          updated={() => setPolicyRefresh((n) => n + 1)}
        />
      )}
    </AppShell>
  );
}

// Picks the reply or note tab in the open thread, then focuses its field once
// the composer for that audience has mounted.
function focusComposer(audience: "outgoing" | "note") {
  const tab = document.querySelectorAll<HTMLButtonElement>(
    ".thread .audience-tabs button",
  )[audience === "note" ? 1 : 0];
  if (!tab) return void toast("Open a conversation first.");
  if (tab.getAttribute("aria-pressed") !== "true") tab.click();
  let frames = 10;
  const attempt = () => {
    const field = document.getElementById(`draft-${audience}`);
    if (field) field.focus();
    else if (frames-- > 0) requestAnimationFrame(attempt);
  };
  requestAnimationFrame(attempt);
}
