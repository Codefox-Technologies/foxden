"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslations } from "next-intl";
import { ArrowUp, Check, ChevronLeft, Eye, EyeOff, History, LoaderCircle, SquarePen, Sparkles, TriangleAlert, X } from "lucide-react";
import { readErrorBody } from "@codefox/shared/http/client";
import { Button, Chip, IconButton, Textarea } from "@brand/react/controls";
import { isMac } from "@brand/react/keys";
import { safeSession } from "@brand/react/storage";
import { useKeydown } from "@brand/react/use-keydown";
import { cx, timeAgo } from "@/components/ui";
import type { TurnLine } from "@/modules/copilot/agent";
import { VISITED_MAX, screenPage, type RecordType, type ScreenPage, type VisitedPage } from "@/modules/copilot/screen";
import { pageOfPath } from "@/modules/settings/pages";
import { CopilotMarkdown, plainText } from "./markdown";

/**
 * The CRM Copilot's panel, mounted once by the CRM layout so it outlives every
 * navigation: a chat on the right of every page (the whole screen on a phone)
 * that knows the page you are on and the pages you visited this session.
 *
 * Non-modal on purpose: the page stays usable beside it, so a record link in
 * an answer opens the record with the chat still there. Open and the current
 * chat survive a reload of the tab (sessionStorage); the chats themselves are
 * kept on the server, the person's alone.
 */

const OPEN_EVENT = "fennec:open-copilot";
const KEY_OPEN = "fennec:copilot:open";
const KEY_THREAD = "fennec:copilot:thread";
const KEY_VISITED = "fennec:copilot:visited";

/** Open the panel from anywhere (the sidebar's button, the palette). */
export function openCopilot(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

/** Cmd+J on a Mac, Ctrl+J elsewhere: both work everywhere, typing included. */
function isCopilotChord(event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey?: boolean }): boolean {
  return event.key.toLowerCase() === "j" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
}

/** The sidebar's way in, worn like the search button above it. */
export function CopilotLauncher({ compact = false, label }: { compact?: boolean; label: string }) {
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMac()), []);
  return (
    <button
      type="button"
      data-copilot-launcher
      className={cx("fx-palette-trigger mb-2", compact && "is-compact")}
      onClick={openCopilot}
      aria-label={compact ? label : undefined}
      title={compact ? label : undefined}
      aria-keyshortcuts="Meta+J Control+J"
    >
      <Sparkles className="size-4 shrink-0" aria-hidden />
      {!compact && <span>{label}</span>}
      {!compact && <kbd className="fx-palette-key">{mac ? "⌘J" : "Ctrl J"}</kbd>}
    </button>
  );
}

type Step = { id: number; tool: string; label: string; status: "running" | "done" | "failed" };
type Proposal = {
  messageId: string;
  tool: string;
  summary: string;
  args: Record<string, unknown>;
  status: "pending" | "running" | "done" | "cancelled" | "failed";
  result?: { text: string; links: { label: string; href: string }[] };
  error?: string;
};
type Thread = { id: string; title: string; updatedAt: string };
type UserMessage = { key: string; role: "user"; content: string };
type CopilotMessage = { key: string; role: "assistant"; content: string; steps: Step[]; proposal?: Proposal; error?: string; busy: boolean };
type Message = UserMessage | CopilotMessage;

type StoredMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  steps: Omit<Step, "id">[];
  proposal: Omit<Proposal, "messageId" | "error"> | null;
};

function fromStored(row: StoredMessage): Message {
  if (row.role === "user") return { key: row.id, role: "user", content: row.content };
  return {
    key: row.id,
    role: "assistant",
    content: row.content,
    steps: row.steps.map((s, id) => ({ ...s, id })),
    proposal: row.proposal ? { ...row.proposal, messageId: row.id } : undefined,
    busy: false,
  };
}

/** The page's own heading: what the person sees as its title. */
function heading(): string {
  const h1 = document.querySelector<HTMLElement>(".fx-shell-main h1");
  return (h1?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function readVisited(): VisitedPage[] {
  try {
    const list = JSON.parse(safeSession.get(KEY_VISITED) ?? "[]") as VisitedPage[];
    return Array.isArray(list) ? list.slice(-VISITED_MAX) : [];
  } catch {
    return [];
  }
}

/**
 * The prompts that need the outbound agents' Slack channel: last night is in
 * its nightly post (`outbound_agent_posts`) and feedback is posted there
 * (`send_agent_feedback`). Without the channel neither tool exists, so neither
 * prompt is offered.
 */
const NEEDS_SLACK = new Set(["leadFeedback", "agentLastNight"]);

/** The three prompts the empty chat offers for this page, as catalogue keys. */
export function suggestionsFor(page: ScreenPage | null, slack: boolean): string[] {
  const byRecord: Partial<Record<RecordType, string[]>> = {
    lead: ["leadAgent", "leadFeedback", "nextStep"],
    deal: ["summariseDeal", "nextStep", "agentLastNight"],
    contact: ["summariseContact", "nextStep", "agentLastNight"],
    company: ["summariseCompany", "nextStep", "agentLastNight"],
  };
  const key = page ? pageOfPath(page.path) : undefined;
  const keys =
    page?.recordType && byRecord[page.recordType]
      ? byRecord[page.recordType]!
      : key === "dashboard" || page?.recordType === "dashboard"
        ? ["weekChanges", "summariseList", "agentLastNight"]
        : key && key !== "myWeek"
          ? ["summariseList", "attention", "agentLastNight"]
          : ["attention", "agentLastNight", "weekChanges"];
  if (slack) return keys;
  const kept = keys.filter((k) => !NEEDS_SLACK.has(k));
  return [...new Set([...kept, "attention", "weekChanges", "summariseList"])].slice(0, 3);
}

export function Copilot({ userName, outboundAgents }: { userName: string; outboundAgents: boolean }) {
  const t = useTranslations("copilot");
  const nav = useTranslations("nav");
  const pathname = usePathname();
  const titleId = useId();
  const inputId = useId();

  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"chat" | "history">("chat");
  const [messages, setMessages] = useState<Message[]>([]);
  const [threadId, setThreadId] = useState<string | null>(null);
  // Null while it loads.
  const [threads, setThreads] = useState<Thread[] | "failed" | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [share, setShare] = useState(true);
  const [here, setHere] = useState<ScreenPage | null>(null);
  const [announce, setAnnounce] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const threadRef = useRef<string | null>(null);
  const restored = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const rememberThread = useCallback((id: string | null) => {
    threadRef.current = id;
    setThreadId(id);
    if (id) safeSession.set(KEY_THREAD, id);
    else safeSession.remove(KEY_THREAD);
  }, []);

  const loadThread = useCallback(
    async (id: string) => {
      abortRef.current?.abort();
      abortRef.current = null;
      setBusy(false);
      setView("chat");
      setNotice(null);
      setMessages([]);
      setLoading(true);
      try {
        const res = await fetch(`/api/copilot/threads/${encodeURIComponent(id)}`);
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { messages: StoredMessage[] };
        rememberThread(id);
        setMessages(data.messages.map(fromStored));
      } catch {
        rememberThread(null);
        setNotice(t("chatGone"));
      } finally {
        setLoading(false);
      }
    },
    [rememberThread, t],
  );
  const loadRef = useRef(loadThread);
  loadRef.current = loadThread;

  // Where the tab left it: open or not, and which chat. Once, on mount.
  useEffect(() => {
    setOpen(safeSession.get(KEY_OPEN) === "1");
    const saved = safeSession.get(KEY_THREAD);
    if (saved) void loadRef.current(saved);
    restored.current = true;
  }, []);
  useEffect(() => {
    if (restored.current) safeSession.set(KEY_OPEN, open ? "1" : "0");
  }, [open]);
  // On a wide screen the page makes room for the panel instead of sliding
  // under it (globals.css reads this), so the record stays in full view.
  useEffect(() => {
    const root = document.documentElement;
    if (open) root.dataset.copilot = "open";
    else delete root.dataset.copilot;
    return () => {
      delete root.dataset.copilot;
    };
  }, [open]);

  // The page you are on, and the trail of pages this tab visited: the same
  // address read again only updates its heading.
  const capture = useCallback((): ScreenPage => {
    const page = screenPage(`${window.location.pathname}${window.location.search}`, heading());
    setHere(page);
    const visited = readVisited();
    const last = visited[visited.length - 1];
    if (last?.path === page.path) last.title = page.title || last.title;
    else visited.push({ ...page, at: new Date().toISOString() });
    safeSession.set(KEY_VISITED, JSON.stringify(visited.slice(-VISITED_MAX)));
    return page;
  }, []);

  // Read on every navigation, a change of filter in the query included. A page
  // still showing its loading skeleton has no heading yet, so the main column
  // is watched until a new one is drawn (five seconds at most) and read again.
  // Opening the panel and sending a message read it once more.
  const search = useSearchParams().toString();
  useEffect(() => {
    setShare(true);
    let seen = capture().title;
    const main = document.querySelector(".fx-shell-main");
    if (!main) return;
    const observer = new MutationObserver(() => {
      const now = heading();
      if (!now || now === seen) return;
      seen = capture().title;
      observer.disconnect();
    });
    observer.observe(main, { childList: true, subtree: true, characterData: true });
    const timer = window.setTimeout(() => observer.disconnect(), 5_000);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [pathname, search, capture]);

  const show = useCallback(() => {
    if (!returnFocus.current) returnFocus.current = document.activeElement as HTMLElement | null;
    setOpen(true);
  }, []);
  const hide = useCallback(() => {
    setOpen(false);
    const back = returnFocus.current;
    returnFocus.current = null;
    window.requestAnimationFrame(() => {
      const target =
        back && back !== document.body && back.isConnected ? back : document.querySelector<HTMLElement>("[data-copilot-launcher]");
      target?.focus();
    });
  }, []);

  useEffect(() => {
    window.addEventListener(OPEN_EVENT, show);
    return () => window.removeEventListener(OPEN_EVENT, show);
  }, [show]);
  useKeydown((event) => {
    if (!isCopilotChord(event)) return;
    event.preventDefault();
    if (open) hide();
    else show();
  });
  useEffect(() => {
    if (open && view === "chat") inputRef.current?.focus();
  }, [open, view]);
  useEffect(() => {
    if (open) capture();
  }, [open, capture]);

  // Newest at the bottom, in view; no glide for someone who asked for less motion.
  useEffect(() => {
    if (!open) return;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    endRef.current?.scrollIntoView({ block: "end", behavior: still ? "auto" : "smooth" });
  }, [messages, open]);

  // The box grows with what is typed, up to a few lines.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft, open]);

  const patch = (key: string, change: (m: CopilotMessage) => CopilotMessage) =>
    setMessages((all) => all.map((m) => (m.key === key && m.role === "assistant" ? change(m) : m)));

  /** A route's refusal in words, for the two it answers without a sentence of its own. */
  const refusal = (status: number, body: unknown): string => {
    if (status === 401) return t("signedOut");
    const said = readErrorBody(body).message;
    if (status === 404 && (!said || said === "Not found")) return t("switchedOff");
    return said ?? t("dropped");
  };

  async function send(text: string, retryKey?: string) {
    const message = text.trim();
    if (!message || busy) return;
    const key = `reply-${Date.now()}`;
    setMessages((all) => [
      ...(retryKey ? all.filter((m) => m.key !== retryKey) : [...all, { key: `you-${Date.now()}`, role: "user" as const, content: message }]),
      { key, role: "assistant", content: "", steps: [], busy: true },
    ]);
    if (!retryKey) setDraft("");
    // A suggestion or Retry was pressed: typing carries on where it always is.
    inputRef.current?.focus();
    setBusy(true);
    setNotice(null);
    // The heading as it is now: the page may have finished drawing since it was last read.
    const current = capture();
    const page = share ? current : null;
    const controller = new AbortController();
    abortRef.current = controller;
    let finished = false;
    const fail = (error: string) => {
      finished = true;
      patch(key, (m) => ({ ...m, busy: false, error }));
      setAnnounce(error);
    };
    const handle = (line: TurnLine) => {
      if (line.type === "thread") rememberThread(line.threadId);
      else if (line.type === "step") {
        patch(key, (m) => ({
          ...m,
          steps: m.steps.some((s) => s.id === line.id)
            ? m.steps.map((s) => (s.id === line.id ? { ...s, status: line.status } : s))
            : [...m.steps, { id: line.id, tool: line.tool, label: line.label, status: line.status }],
        }));
      } else if (line.type === "answer") {
        finished = true;
        patch(key, (m) => ({ ...m, key: line.messageId, busy: false, content: line.text }));
        setAnnounce(plainText(line.text));
      } else if (line.type === "proposal") {
        finished = true;
        patch(key, (m) => ({
          ...m,
          key: line.messageId,
          busy: false,
          content: line.summary,
          proposal: { messageId: line.messageId, tool: line.tool, summary: line.summary, args: line.args, status: "pending" },
        }));
        setAnnounce(`${t("proposal")}: ${line.summary}`);
      } else if (line.type === "error") fail(line.text);
    };
    try {
      const res = await fetch("/api/copilot/turn", {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          threadId: threadRef.current ?? undefined,
          message,
          screen: page ? { path: page.path, title: page.title } : null,
          visited: page ? readVisited().map(({ path, title, at }) => ({ path, title, at })) : [],
        }),
      });
      if (!res.ok || !res.body) {
        fail(refusal(res.status, await res.json().catch(() => null)));
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        let at: number;
        while ((at = buffer.indexOf("\n")) >= 0) {
          const raw = buffer.slice(0, at).trim();
          buffer = buffer.slice(at + 1);
          if (!raw) continue;
          try {
            handle(JSON.parse(raw) as TurnLine);
          } catch {
            // A line that is not JSON is not ours to show.
          }
        }
        if (done) break;
      }
    } catch {
      // Offline, or the stream broke: the finally says the connection dropped,
      // unless this chat was left for a new one.
    } finally {
      // A turn left for a new chat or an old one has already handed the
      // composer back; only the turn still in view releases it.
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(false);
        setShare(true);
      }
      if (!finished && !controller.signal.aborted) fail(t("dropped"));
    }
  }

  function retry(key: string) {
    const index = messages.findIndex((m) => m.key === key);
    const asked = messages.slice(0, index).findLast((m) => m.role === "user");
    if (asked) void send(asked.content, key);
  }

  async function decide(proposal: Proposal, decision: "confirm" | "cancel") {
    const update = (change: Partial<Proposal>) =>
      patch(proposal.messageId, (m) => (m.proposal ? { ...m, proposal: { ...m.proposal, ...change } } : m));
    update({ status: "running", error: undefined });
    try {
      const res = await fetch(`/api/copilot/proposals/${encodeURIComponent(proposal.messageId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      const body = (await res.json().catch(() => null)) as
        | { status?: Proposal["status"]; text?: string; links?: { label: string; href: string }[]; error?: string }
        | null;
      // A 409 is a change decided already (the answer to a first press lost on
      // the way back, or another tab): it says how it ended, and is drawn so.
      if (body?.status && (res.ok || res.status === 409)) {
        const text = body.text || (body.status === "cancelled" ? t("cancelled") : "");
        const error = text ? undefined : refusal(res.status, body);
        update({ status: body.status, result: text ? { text, links: body.links ?? [] } : undefined, error });
        setAnnounce(text || error || "");
        return;
      }
      const error = refusal(res.status, body);
      update({ status: "pending", error });
      setAnnounce(error);
    } catch {
      update({ status: "pending", error: t("dropped") });
    }
  }

  function newChat() {
    abortRef.current?.abort();
    abortRef.current = null;
    rememberThread(null);
    setMessages([]);
    setNotice(null);
    setView("chat");
    setBusy(false);
    inputRef.current?.focus();
  }

  async function loadThreads() {
    setThreads(null);
    try {
      const res = await fetch("/api/copilot/threads");
      if (!res.ok) throw new Error(String(res.status));
      setThreads(((await res.json()) as { threads: Thread[] }).threads);
    } catch {
      setThreads("failed");
    }
  }

  function openHistory() {
    if (view === "history") {
      setView("chat");
      return;
    }
    setView("history");
    void loadThreads();
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      hide();
    }
  };

  const pageLabel = here
    ? here.recordType
      ? `${t(`records.${here.recordType}`)} · ${here.title || here.recordId}`
      : here.title || (pageOfPath(here.path) ? nav(pageOfPath(here.path)!) : nav("settings"))
    : null;
  const firstName = userName.split(/\s+/)[0] || userName;

  return (
    <>
      <div aria-live="polite" className="sr-only">
        {announce}
      </div>
      {open ? (
        <aside
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          onKeyDown={onKeyDown}
          onClickCapture={(event) => {
            // On a phone the panel covers the page, so a record followed from
            // it would open out of sight: close the panel to show it. Beside the
            // page, on a wider screen, it stays open.
            const link = (event.target as Element).closest?.("a[href^='/']");
            if (link && window.matchMedia("(max-width: 639px)").matches) hide();
          }}
          className={cx(
            "fixed inset-0 z-55 flex flex-col bg-card text-card-foreground shadow-2xl",
            "pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]",
            "sm:inset-y-0 sm:right-0 sm:left-auto sm:w-[440px] sm:border-l sm:border-border",
            "animate-in fade-in slide-in-from-right-6 duration-200 motion-reduce:animate-none",
          )}
        >
          <header className="flex items-center gap-1.5 border-b border-border px-3 py-2.5">
            {view === "history" ? (
              <IconButton aria-label={t("back")} onClick={() => setView("chat")}>
                <ChevronLeft className="size-4" aria-hidden />
              </IconButton>
            ) : (
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary" aria-hidden>
                <Sparkles className="size-4" />
              </span>
            )}
            <h2 id={titleId} className="ml-1 min-w-0 flex-1 truncate font-heading text-base font-semibold text-foreground">
              {view === "history" ? t("recent") : t("name")}
            </h2>
            <IconButton aria-label={t("newChat")} title={t("newChat")} onClick={newChat}>
              <SquarePen className="size-4" aria-hidden />
            </IconButton>
            <IconButton aria-label={t("recent")} title={t("recent")} aria-pressed={view === "history"} onClick={openHistory}>
              <History className="size-4" aria-hidden />
            </IconButton>
            <IconButton aria-label={t("close")} title={t("close")} onClick={hide}>
              <X className="size-4" aria-hidden />
            </IconButton>
          </header>

          {view === "history" ? (
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
              {threads === null ? (
                <p className="flex items-center gap-2 px-3 py-4 text-sm text-muted-foreground">
                  <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
                  {t("loadingChat")}
                </p>
              ) : threads === "failed" ? (
                <div role="alert" className="flex flex-wrap items-center gap-2 px-3 py-4 text-sm">
                  <TriangleAlert className="size-4 shrink-0 text-danger-600" aria-hidden />
                  <span className="min-w-0 flex-1 text-foreground">{t("chatsFailed")}</span>
                  <Button size="xs" onClick={() => void loadThreads()}>
                    {t("retry")}
                  </Button>
                </div>
              ) : threads.length === 0 ? (
                <p className="px-3 py-6 text-sm text-muted-foreground">{t("noChats")}</p>
              ) : (
                <ul className="grid grid-cols-1 gap-0.5">
                  {threads.map((thread) => (
                    <li key={thread.id}>
                      <button
                        type="button"
                        onClick={() => void loadThread(thread.id)}
                        aria-current={thread.id === threadId ? "true" : undefined}
                        className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-muted aria-[current=true]:bg-muted"
                      >
                        <span className="min-w-0 truncate text-sm font-medium text-foreground">{thread.title}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">{timeAgo(thread.updatedAt)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <>
              {pageLabel ? (
                <div className="flex items-center gap-2 border-b border-border bg-(--fx-surface-tint) px-4 py-2 text-xs">
                  {share ? (
                    <span className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground">
                      <Eye className="size-3.5 shrink-0" aria-hidden />
                      <span className="shrink-0">{t("lookingAt")}:</span>
                      <span className="min-w-0 truncate font-medium text-foreground">{pageLabel}</span>
                    </span>
                  ) : (
                    <span className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground">
                      <EyeOff className="size-3.5 shrink-0" aria-hidden />
                      <span className="truncate">{t("notSharing")}</span>
                    </span>
                  )}
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-pressed={share}
                    onClick={() => setShare((on) => !on)}
                    title={t("sharePage")}
                    aria-label={t("sharePage")}
                  >
                    {share ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
                  </Button>
                </div>
              ) : null}

              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
                {notice ? (
                  <p role="alert" className="mb-3 flex items-center gap-2 text-sm text-danger-600">
                    <TriangleAlert className="size-4 shrink-0" aria-hidden />
                    {notice}
                  </p>
                ) : null}
                {loading ? (
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
                    {t("loadingChat")}
                  </p>
                ) : messages.length === 0 ? (
                  <div className="flex min-h-full flex-col justify-end gap-5">
                    <div className="space-y-3">
                      <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary" aria-hidden>
                        <Sparkles className="size-5" />
                      </span>
                      <p className="text-sm text-muted-foreground">{t("greeting", { name: firstName })}</p>
                    </div>
                    <div>
                      <p className="fx-eyebrow mb-2">{t("suggestions")}</p>
                      <ul className="grid grid-cols-1 gap-2">
                        {suggestionsFor(share ? here : null, outboundAgents).map((key) => (
                          <li key={key}>
                            <button
                              type="button"
                              onClick={() => void send(t(`suggest.${key}`))}
                              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-left text-sm text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5"
                            >
                              {t(`suggest.${key}`)}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                ) : (
                  <ol className="space-y-5">
                    {messages.map((m) =>
                      m.role === "user" ? (
                        <li key={m.key} className="flex justify-end">
                          <p className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-sm whitespace-pre-wrap break-words text-primary-foreground v9:bg-[var(--fx-surface-2)] v9:text-[var(--fx-ink)]">
                            {m.content}
                          </p>
                        </li>
                      ) : (
                        <li key={m.key} className="flex gap-2.5">
                          <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary" aria-hidden>
                            <Sparkles className="size-3.5" />
                          </span>
                          <div className="min-w-0 flex-1 space-y-2.5">
                            {m.steps.length ? (
                              <ul className="flex flex-wrap gap-1.5" aria-label={t("thinking")}>
                                {m.steps.map((s) => (
                                  <li key={s.id}>
                                    <Chip tone={s.status === "done" ? "success" : s.status === "failed" ? "warning" : "quiet"} className="gap-1">
                                      {s.status === "running" ? (
                                        <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" aria-hidden />
                                      ) : s.status === "done" ? (
                                        <Check className="size-3" aria-hidden />
                                      ) : (
                                        <TriangleAlert className="size-3" aria-hidden />
                                      )}
                                      {s.label}
                                    </Chip>
                                  </li>
                                ))}
                              </ul>
                            ) : null}
                            {m.busy && !m.steps.some((s) => s.status === "running") ? (
                              <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                                <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
                                {t("thinking")}
                              </p>
                            ) : null}
                            {m.proposal ? (
                              <ProposalCard proposal={m.proposal} onDecide={(d) => void decide(m.proposal!, d)} />
                            ) : m.content ? (
                              <div className="text-foreground">
                                <CopilotMarkdown text={m.content} />
                              </div>
                            ) : null}
                            {m.error ? (
                              <div role="alert" className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm">
                                <TriangleAlert className="size-4 shrink-0 text-danger-600" aria-hidden />
                                <span className="min-w-0 flex-1 text-foreground">{m.error}</span>
                                <Button size="xs" onClick={() => retry(m.key)} disabled={busy}>
                                  {t("retry")}
                                </Button>
                              </div>
                            ) : null}
                          </div>
                        </li>
                      ),
                    )}
                  </ol>
                )}
                <div ref={endRef} />
              </div>

              <form
                className="border-t border-border p-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void send(draft);
                }}
              >
                <label htmlFor={inputId} className="sr-only">
                  {t("inputLabel")}
                </label>
                <div className="flex items-end gap-2">
                  <Textarea
                    ref={inputRef}
                    id={inputId}
                    rows={1}
                    value={draft}
                    maxLength={4000}
                    placeholder={t("placeholder")}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        void send(draft);
                      }
                    }}
                    className="max-h-40 min-h-0 flex-1 resize-none"
                  />
                  <IconButton type="submit" variant="primary" aria-label={t("send")} title={t("send")} disabled={!draft.trim() || busy}>
                    <ArrowUp className="size-4" aria-hidden />
                  </IconButton>
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {t("hint")}. {t("disclaimer")}
                </p>
              </form>
            </>
          )}
        </aside>
      ) : null}
    </>
  );
}

/**
 * A change waiting for its person. What Confirm will send is shown in full,
 * first and never folded away: the summary is the model's own words, which a
 * note or a post it read can steer, so the person decides on the arguments.
 */
export function ProposalCard({ proposal, onDecide }: { proposal: Proposal; onDecide: (decision: "confirm" | "cancel") => void }) {
  const t = useTranslations("copilot");
  const tool = proposal.tool.replace(/_/g, " ");
  return (
    <div className="space-y-3 rounded-xl border border-border bg-(--fx-surface-tint) p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="fx-eyebrow">{t("proposal")}</span>
        <Chip tone="accent">{tool.charAt(0).toUpperCase() + tool.slice(1)}</Chip>
      </div>
      <div>
        <p className="mb-1 text-xs font-medium text-muted-foreground">{t("willSend")}</p>
        <dl className="grid grid-cols-1 gap-x-3 gap-y-1 rounded-lg border border-border bg-background px-3 py-2 text-sm sm:grid-cols-[max-content_minmax(0,1fr)]">
          {Object.entries(proposal.args).map(([key, value]) => (
            <div key={key} className="contents">
              <dt className="font-mono text-xs text-muted-foreground sm:pt-0.5">{key}</dt>
              <dd className="break-words whitespace-pre-wrap text-foreground">{typeof value === "string" ? value : JSON.stringify(value)}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div>
        <p className="mb-1 text-xs font-medium text-muted-foreground">{t("copilotSays")}</p>
        <div className="text-foreground">
          <CopilotMarkdown text={proposal.summary} />
        </div>
      </div>
      {proposal.status === "pending" ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="primary" onClick={() => onDecide("confirm")}>
            {t("confirm")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onDecide("cancel")}>
            {t("cancel")}
          </Button>
        </div>
      ) : null}
      {proposal.status === "running" ? (
        <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
          {t("working")}
        </p>
      ) : null}
      {proposal.result ? (
        <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className={cx("flex items-center gap-1.5", proposal.status === "failed" ? "text-danger-600" : "text-foreground")}>
            {proposal.status === "done" ? <Check className="size-4 text-success-600" aria-hidden /> : null}
            {proposal.status === "failed" ? <TriangleAlert className="size-4" aria-hidden /> : null}
            {proposal.result.text}
          </span>
          {proposal.result.links.map((link) => (
            <Link key={link.href} href={link.href} className="font-medium text-accent-700 underline underline-offset-2 hover:text-accent-800 dark:text-accent-300">
              {link.label}
            </Link>
          ))}
        </p>
      ) : null}
      {proposal.error ? (
        <p role="alert" className="text-sm text-danger-600">
          {proposal.error}
        </p>
      ) : null}
    </div>
  );
}
