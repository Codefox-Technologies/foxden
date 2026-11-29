"use client";

import {
  AlertTriangle,
  Check,
  ChevronDown,
  CircleSlash,
  LifeBuoy,
  RefreshCw,
  X,
  Zap,
  ZapOff,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@brand/react/controls";
import type { MeetingStatus } from "@/lib/types";
import { cn } from "@/lib/utils";
import { agentAssistApi, AgentAssistApiError } from "./api";
import {
  actionErrorMessage,
  activeCard,
  assistStatus,
  CALL_TYPE_OPTIONS,
  callTypeChip,
  canAskForHelp,
  cardAgeLabel,
  cardFreshness,
  helpResultMessage,
  isMeetingEnded,
  visibleCard,
  type AgentAssistPostRequest,
  type AgentAssistSnapshot,
  type AssistStatusKind,
  type CallType,
  type CallTypeSource,
} from "./model";

/**
 * The Agent Assist surface ("live answer cards") at the top of Sidecar's
 * console: an on/off control, a one-line status, and at most one glanceable
 * card. Sidecar mounts it outside its own start gate and view switch, so it is
 * reachable before Sidecar's analysis is started and survives tab switches.
 * Self-contained on purpose — it fetches its own state (mount, every sidecar
 * refresh signal, and a light poll while on) and posts its own mutations, so
 * SidecarPanel carries nothing of it beyond a generic slot.
 *
 * Contracts worth naming:
 *
 *   - Nothing here is visible to meeting participants; this renders inside the
 *     operator's internal console only.
 *   - The headline is model text, but the expansion body (`packBody`) is the
 *     curated pack entry verbatim, rendered as plain whitespace-preserving
 *     text. No markdown interpretation, no injected HTML.
 *   - Turning cards on/off is NOT optimistic: the control reports "on" only
 *     after the server confirms, so an invited reader (403) never sees a false
 *     "listening". The first 403 switches the surface to a read-only note.
 *   - With agent-assist-jev on (the server's `state.jev`), two more controls:
 *     the call-type chip in the header (what kind of call this is — only a
 *     sales call gets automatic cards) and "I need help", which asks for one
 *     card now whether or not live cards are on. Neither is optimistic either.
 */

interface Props {
  meetingId: string;
  refreshSignal: number;
  /** Drives "call ended" handling; cards never show on an ended meeting. */
  meetingStatus?: MeetingStatus;
  /** Whether any transcript has arrived; undefined skips the notetaker hint. */
  transcriptStarted?: boolean;
}

/** Safety-net poll while on: covers a card published while the event stream was down. */
const ARMED_POLL_MS = 15_000;

type LoadState = "loading" | "ready" | "absent" | "failed";

export function AgentAssistNow({ meetingId, refreshSignal, meetingStatus, transcriptStarted }: Props) {
  const [snapshot, setSnapshot] = useState<AgentAssistSnapshot | null>(null);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [canOperate, setCanOperate] = useState(true);
  const [pending, setPending] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [helpNote, setHelpNote] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const requestSeq = useRef(0);
  const snapshotRef = useRef<AgentAssistSnapshot | null>(null);
  const mutationInFlight = useRef(false);
  const announcedCardId = useRef<string | null | undefined>(undefined);

  const accept = useCallback((next: AgentAssistSnapshot | null) => {
    snapshotRef.current = next;
    setSnapshot(next);
  }, []);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    try {
      const next = await agentAssistApi.get(meetingId);
      if (seq !== requestSeq.current) return;
      if (mutationInFlight.current) return;
      accept(next);
      setLoadState(next.state ? "ready" : "absent");
      setRefreshFailed(false);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      if (snapshotRef.current) {
        // Mid-call refresh failure: keep the last good card on screen, say so quietly.
        setRefreshFailed(true);
      } else if (err instanceof AgentAssistApiError && err.status === 404) {
        // The capability is genuinely absent here (no durable store). Stay out
        // of the way; the route deliberately says nothing about why.
        setLoadState("absent");
      } else {
        setLoadState("failed");
      }
    }
  }, [accept, meetingId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (refreshSignal === 0) return;
    void load();
  }, [refreshSignal, load]);

  const armed = !!snapshot?.state?.armed;
  // Either side may learn first that the call is over: the meeting prop via
  // the realtime list, or the server's own reading in the GET state.
  const ended = (meetingStatus ? isMeetingEnded(meetingStatus) : false) || !!snapshot?.state?.ended;

  // Belt and braces for the realtime path: while on, re-read every 15s (one
  // cheap GET, skipped for background tabs) so a card published during an
  // event-stream gap still lands, plus once when the tab comes back.
  useEffect(() => {
    if (!armed || ended) return;
    const visible = () => document.visibilityState === "visible";
    const timer = setInterval(() => {
      if (visible()) void load();
    }, ARMED_POLL_MS);
    const onVisible = () => {
      if (visible()) void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [armed, ended, load]);

  const post = useCallback(
    async (
      payload: AgentAssistPostRequest,
      key: string,
      optimistic: AgentAssistSnapshot | null,
    ) => {
      if (pending) return;
      const before = snapshotRef.current;
      let reconcileAfterFailure = false;
      // Invalidate a quiet GET already in flight; its snapshot may predate
      // this mutation and must never resurrect a handled card.
      ++requestSeq.current;
      mutationInFlight.current = true;
      setPending(key);
      setActionError(null);
      if (optimistic) accept(optimistic);
      if (payload.type === "help") setHelpNote(null);
      try {
        const next = await agentAssistApi.post(meetingId, payload);
        accept(next);
        setRefreshFailed(false);
        if (payload.type === "arm") setAnnouncement("Live cards are on.");
        if (payload.type === "disarm") setAnnouncement("Live cards are off.");
        if (payload.type === "help") {
          const note = helpResultMessage(next.help);
          setHelpNote(note);
          // A card announces itself through the new-card effect below.
          if (note) setAnnouncement(note);
        }
      } catch (err) {
        // Roll back only if nothing newer landed while the request was out.
        if (optimistic && snapshotRef.current === optimistic) accept(before);
        if (err instanceof AgentAssistApiError && err.status === 403) {
          // Invited reader, not the operator: switch to the read-only note
          // instead of letting every tap fail the same way.
          setCanOperate(false);
        } else {
          reconcileAfterFailure = true;
          setActionError(
            actionErrorMessage(
              payload.type,
              err instanceof AgentAssistApiError ? err.status : 0,
              err instanceof AgentAssistApiError ? err.code : null,
            ),
          );
        }
      } finally {
        mutationInFlight.current = false;
        setPending(null);
        // The server may have committed even though this tab lost the
        // response; re-read after releasing the mutation guard.
        if (reconcileAfterFailure) void load();
      }
    },
    [accept, load, meetingId, pending],
  );

  const newest = snapshot ? activeCard(snapshot.cards) : null;
  const card = snapshot ? visibleCard(snapshot.cards, now, ended) : null;

  // Tick the age label (and the stale/expired fade) only while a card exists.
  useEffect(() => {
    if (!newest) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [newest?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Announce a newly arrived card politely — never the one already on screen at mount.
  useEffect(() => {
    if (!snapshot) return;
    const id = card?.id ?? null;
    if (announcedCardId.current === undefined) {
      announcedCardId.current = id;
      return;
    }
    if (card && id !== announcedCardId.current) setAnnouncement(`New live card: ${card.headline}`);
    announcedCardId.current = id;
  }, [card?.id, snapshot !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loadState === "absent") return null;
  const state = snapshot?.state ?? null;

  const setArmed = (next: boolean) =>
    void post({ type: next ? "arm" : "disarm" }, next ? "arm" : "disarm", null);

  const actOnCard = (acted: NonNullable<typeof card>, action: "useful" | "dismissed") => {
    if (!snapshot) return;
    void post({ type: "card", cardId: acted.id, action }, `${action}:${acted.id}`, {
      ...snapshot,
      cards: snapshot.cards.map((item) =>
        item.id === acted.id ? { ...item, status: action } : item,
      ),
    });
  };

  const status = state
    ? assistStatus({
        armed: state.armed,
        runCount: state.runCount,
        lastErrorCode: state.lastErrorCode,
        runCap: state.runCap ?? snapshot?.runCap ?? null,
        transcriptStarted,
        ended,
        callType: state.jev ? state.callType : null,
      })
    : null;
  const chip = state?.jev ? callTypeChip(state.callType, state.callTypeSource) : null;
  const showHelp = canAskForHelp({ jev: !!state?.jev, canOperate, ended, loaded: !!state });

  const askForHelp = () => void post({ type: "help" }, "help", null);
  const chooseCallType = (callType: CallType) =>
    void post({ type: "set_call_type", callType }, "call_type", null);
  const freshness = card ? cardFreshness(card.createdAt, now) : null;

  return (
    <section
      aria-labelledby="agent-assist-heading"
      data-testid="agent-assist"
      className="rounded-xl border border-border bg-surface-2/40 p-3"
    >
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>

      <div className="flex items-start gap-2.5">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent-soft">
          <Zap className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <h3 id="agent-assist-heading" className="text-xs font-semibold text-foreground">
              Live answer cards
            </h3>
            {armed && (
              <span className="rounded-full border border-success/30 bg-success/10 px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wide text-success">
                On
              </span>
            )}
            {chip && state?.callType && (
              <CallTypeChip
                callType={state.callType}
                source={state.callTypeSource ?? null}
                label={chip.label}
                provenance={chip.provenance}
                editable={canOperate && !ended}
                busy={pending === "call_type"}
                disabled={pending !== null}
                onChoose={chooseCallType}
              />
            )}
          </div>
          <p className="mt-0.5 text-xs leading-relaxed text-muted">
            Suggests what to say when the prospect raises pricing, security, and similar topics.
            Only you see them. Nothing is sent to the call.
          </p>
        </div>
        {armed && canOperate && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={true}
            title="Turn off live answer cards for this call"
            onClick={() => setArmed(false)}
            disabled={pending !== null}
            loading={pending === "disarm"}
            loadingLabel="Turning off…"
            className="shrink-0"
          >
            {pending !== "disarm" && <ZapOff className="h-3.5 w-3.5" aria-hidden="true" />}
            Turn off
          </Button>
        )}
      </div>

      {loadState === "loading" && !snapshot && (
        <p className="mt-2.5 text-xs text-muted-foreground">Checking live cards…</p>
      )}

      {loadState === "failed" && !snapshot && (
        <div
          role="alert"
          className="mt-2.5 flex flex-wrap items-center gap-2 rounded-lg border border-danger/20 bg-danger/10 px-2.5 py-2 text-xs text-danger"
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">Couldn’t load live cards.</span>
          <Button type="button" variant="secondary" size="xs" onClick={() => void load()}>
            <RefreshCw className="h-3 w-3" aria-hidden="true" /> Retry
          </Button>
        </div>
      )}

      {state && !state.armed && canOperate && !ended && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-pressed={false}
          title="Turn on live answer cards for this call. Only you see them; nothing is sent to the call."
          onClick={() => setArmed(true)}
          disabled={pending !== null}
          loading={pending === "arm"}
          loadingLabel="Turning on…"
          className="mt-2.5 w-full"
        >
          {pending !== "arm" && <Zap className="h-3.5 w-3.5" aria-hidden="true" />}
          Turn on live cards
        </Button>
      )}

      {state && !state.armed && canOperate && ended && (
        <p className="mt-2.5 text-xs text-muted-foreground">
          Live cards run during a call; this one has ended.
        </p>
      )}

      {state && !canOperate && (
        <p className="mt-2.5 flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground">
          <CircleSlash className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
          Only the meeting owner or a manager can turn live cards on or off.
        </p>
      )}

      {status && (!card || status.kind !== "listening") && (
        <StatusLine
          kind={status.kind}
          text={status.text}
          usageUrl={status.adminRefusal ? (state?.adminUsageUrl ?? null) : null}
        />
      )}

      {showHelp && (
        <div className="mt-2.5">
          <Button
            type="button"
            variant="primary"
            size="sm"
            title="Get one answer card for what the other side just raised, now. Only you see it."
            onClick={askForHelp}
            disabled={pending !== null}
            loading={pending === "help"}
            loadingLabel="Finding an answer…"
            className="w-full"
          >
            {pending !== "help" && <LifeBuoy className="h-3.5 w-3.5" aria-hidden="true" />}
            I need help
          </Button>
          {helpNote && (
            <p data-testid="agent-assist-help-note" className="mt-1.5 text-xs leading-relaxed text-muted">
              {helpNote}
            </p>
          )}
        </div>
      )}

      {card && (
        <article
          aria-label="Live answer card"
          className={cn(
            "mt-2.5 rounded-xl border border-accent/30 bg-accent-soft/40 p-3.5 shadow-sm transition-opacity",
            freshness === "stale" && "opacity-70",
          )}
        >
          <div className="flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-1 rounded-full border border-accent/30 bg-accent-soft px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wide text-accent-ink">
              <Zap className="h-2.5 w-2.5" aria-hidden="true" />
              Live card
            </span>
            <span className="text-xs tabular-nums text-muted-foreground">
              {freshness === "stale" ? "May be out of date · " : ""}
              {cardAgeLabel(card.createdAt, now)}
            </span>
          </div>
          <h4 className="mt-2 text-sm font-semibold leading-snug text-foreground">
            {card.headline}
          </h4>
          <details className="mt-2">
            <summary className="w-fit cursor-pointer rounded text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring">
              Why this card
            </summary>
            <div className="mt-1.5 border-l-2 border-border pl-2.5 text-xs leading-relaxed text-muted">
              {card.evidence && <p className="italic">“{card.evidence}”</p>}
              {card.packBody ? (
                // The curated pack entry, verbatim. Plain text on purpose.
                <p className="mt-1 whitespace-pre-wrap text-foreground">{card.packBody}</p>
              ) : (
                <p className="mt-1">The cited pack entry is no longer in the knowledge pack.</p>
              )}
            </div>
          </details>
          {canOperate && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              <Button
                type="button"
                variant="primary"
                size="xs"
                onClick={() => actOnCard(card, "useful")}
                disabled={pending !== null}
                loading={pending === `useful:${card.id}`}
                className="gap-1 text-xs"
              >
                {pending !== `useful:${card.id}` && <Check className="h-3 w-3" />}
                Useful
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="xs"
                onClick={() => actOnCard(card, "dismissed")}
                disabled={pending !== null}
                loading={pending === `dismissed:${card.id}`}
                className="gap-1 text-xs"
              >
                {pending !== `dismissed:${card.id}` && <X className="h-3 w-3" />}
                Dismiss
              </Button>
            </div>
          )}
        </article>
      )}

      {refreshFailed && snapshot && (
        <p className="mt-2 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          Couldn’t refresh. Showing the last update.
          <button
            type="button"
            onClick={() => void load()}
            className="rounded px-0.5 font-medium text-accent-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            Retry
          </button>
        </p>
      )}

      {actionError && (
        <p role="alert" className="mt-2 text-xs text-danger">
          {actionError}
        </p>
      )}
    </section>
  );
}

function StatusLine({
  kind,
  text,
  usageUrl,
}: {
  kind: AssistStatusKind;
  text: string;
  /** Codefox Admin → Usage, when the status is Admin refusing Arctic. */
  usageUrl: string | null;
}) {
  const tone =
    kind === "listening" || kind === "quiet"
      ? "text-muted"
      : kind === "ended"
        ? "text-muted-foreground"
        : kind === "capped"
          ? "text-danger"
          : "text-warning";
  return (
    <p
      data-testid="agent-assist-status"
      className={cn("mt-2.5 flex items-start gap-1.5 text-xs leading-relaxed", tone)}
    >
      {kind === "listening" ? (
        <span
          className="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full bg-success motion-safe:animate-pulse"
          aria-hidden="true"
        />
      ) : kind === "quiet" ? (
        <span className="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full bg-muted" aria-hidden="true" />
      ) : (
        <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
      )}
      <span className="min-w-0">
        {text}
        {usageUrl && (
          <>
            {" "}
            <a href={usageUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">
              Open Codefox Admin → Usage
            </a>
          </>
        )}
      </span>
    </p>
  );
}

/**
 * The call-type chip and its small menu. A disclosure button plus a
 * menuitemradio list: Escape or picking closes it and returns focus to the
 * chip; arrow keys move between options. Read-only (plain text) for a viewer
 * who cannot operate the meeting, and once the call has ended.
 */
function CallTypeChip({
  callType,
  source,
  label,
  provenance,
  editable,
  busy,
  disabled,
  onChoose,
}: {
  callType: CallType;
  source: CallTypeSource | null;
  label: string;
  provenance: string;
  editable: boolean;
  busy: boolean;
  disabled: boolean;
  onChoose: (callType: CallType) => void;
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const chipRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const chipClass =
    "inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-surface-2 px-1.5 py-0.5 text-xs font-medium text-foreground";

  useEffect(() => {
    if (!open) return;
    const checked = menuRef.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    (checked ?? menuRef.current?.querySelector<HTMLElement>('[role="menuitemradio"]'))?.focus();
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !chipRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  if (!editable) {
    return (
      <span className={chipClass} data-testid="agent-assist-call-type" data-source={source ?? undefined}>
        {label} <span className="text-muted-foreground">{provenance}</span>
      </span>
    );
  }

  const close = () => {
    setOpen(false);
    chipRef.current?.focus();
  };

  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      items[(at + step + items.length) % items.length]?.focus();
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <span className="relative inline-flex max-w-full">
      <button
        ref={chipRef}
        type="button"
        data-testid="agent-assist-call-type"
        data-source={source ?? undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Call type: ${label} ${provenance}. Change call type`}
        aria-busy={busy || undefined}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          chipClass,
          "fx-press outline-none hover:border-accent/40 focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-60",
        )}
      >
        <span className="truncate">{label}</span>
        <span className="shrink-0 text-muted-foreground">{provenance}</span>
        <ChevronDown className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="Call type"
          onKeyDown={onMenuKey}
          className="absolute left-0 top-full z-20 mt-1 min-w-[10rem] rounded-lg border border-border bg-surface p-1 shadow-lg"
        >
          {CALL_TYPE_OPTIONS.map((option) => {
            const checked = option.value === callType;
            return (
              <button
                key={option.value}
                type="button"
                role="menuitemradio"
                aria-checked={checked}
                onClick={() => {
                  close();
                  if (!checked || source !== "user") onChoose(option.value);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-foreground outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <Check className={cn("h-3 w-3 shrink-0", checked ? "text-accent" : "invisible")} aria-hidden="true" />
                {option.label}
              </button>
            );
          })}
        </div>
      )}
    </span>
  );
}
