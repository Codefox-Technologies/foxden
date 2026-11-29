"use client";

import {
  BadgeAlert,
  Bot,
  BrainCircuit,
  Check,
  ChevronRight,
  CircleCheckBig,
  CircleDot,
  DraftingCompass,
  Eye,
  FilePenLine,
  FlaskConical,
  ListChecks,
  Loader2,
  MessageSquareText,
  Pause,
  Play,
  Radar,
  RefreshCw,
  Send,
  ShieldQuestion,
  Target,
  Workflow,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Meeting } from "@/lib/types";
import type { SidecarPostRequest } from "../types";
import { cn, formatTimecode } from "@/lib/utils";
import { Markdown } from "@/components/Markdown";
import { Button, IconButton } from "@brand/react/controls";
import { Fox } from "@brand/react/Fox";
import { Dialog, DialogContent } from "@brand/react/Dialog";
import { Icon } from "@brand/react/icons";
import { sidecarApi } from "./api";
import { useBrand } from "@/components/Providers";
import { sidecarName } from "@/lib/assistant";
import {
  artifactBody,
  firstActiveInsight,
  humanizeSidecarType,
  rankSidecarInsights,
  type SidecarArtifact,
  type SidecarCertainty,
  type SidecarContextAction,
  type SidecarInsight,
  type SidecarInsightStatus,
  type SidecarSession,
  type SidecarWorkerAction,
} from "./model";

interface Props {
  meeting: Meeting;
  refreshSignal: number;
  onClose: () => void;
  /**
   * An optional node the distribution registry composes into the bottom of the
   * console body.
   *
   * A generic slot, and deliberately so: Sidecar must not know which capability
   * fills it (registry.client.tsx does the composing), but it DOES have to be
   * the one to render it. Below 1920px this console is a drawer — a backdrop and
   * a focus trap — so anything rendered beside it in the same view slot lands
   * UNDER the scrim and outside the trap: visible, dimmed, and unreachable by
   * keyboard. Inside, it inherits the trap and the scroll region like the rest
   * of the console.
   */
  extra?: ReactNode;
  /**
   * An optional node rendered at the top of the console body, above every
   * view and ahead of the Start screen. Same deliberate blindness as `extra`:
   * the registry composes a capability in; Sidecar never learns what it is.
   */
  assistSlot?: ReactNode;
}

type View = "guide" | "scope" | "artifacts";
type ScopeKey = "decisions" | "assumptions" | "gaps" | "contradictions";

const CERTAINTY: Record<
  SidecarCertainty,
  { label: string; explanation: string; className: string }
> = {
  detected: {
    label: "Detected",
    explanation: "Directly stated in the call",
    className: "border-success/30 bg-success/10 text-success",
  },
  inferred: {
    label: "Inferred",
    explanation: "Strongly implied by the conversation",
    className: "border-accent/30 bg-accent-soft text-accent-ink",
  },
  predicted: {
    label: "Predicted",
    explanation: "Likely to arise next",
    className: "border-warning/30 bg-warning/10 text-warning",
  },
  generated: {
    label: "Generated",
    explanation: "Created deliberately to red-team the scope",
    className: "border-border-strong bg-surface-2 text-muted",
  },
};

const SCOPE_META: Record<
  ScopeKey,
  { label: string; singular: string; icon: typeof Check; tone: string }
> = {
  decisions: { label: "Decisions", singular: "decision", icon: Check, tone: "text-success" },
  assumptions: {
    label: "Assumptions",
    singular: "assumption",
    icon: CircleDot,
    tone: "text-accent",
  },
  gaps: { label: "Gaps", singular: "gap", icon: ShieldQuestion, tone: "text-warning" },
  contradictions: {
    label: "Conflicts",
    singular: "contradiction",
    icon: BadgeAlert,
    tone: "text-danger",
  },
};

const QUICK_ACTIONS: readonly {
  action: SidecarWorkerAction;
  label: string;
  title: string;
  icon: typeof Radar;
}[] = [
  {
    action: "red_team",
    label: "Red-team",
    title: "Generate likely CTO, CFO, security, procurement, and user objections",
    icon: Radar,
  },
  {
    action: "architecture",
    label: "Architecture",
    title: "Run an architecture analysis with options and trade-offs",
    icon: DraftingCompass,
  },
  {
    action: "estimate",
    label: "Estimate",
    title: "Prepare a scope estimate with explicit assumptions",
    icon: ListChecks,
  },
  {
    action: "live_prd",
    label: "Refresh PRD",
    title: "Refresh the versioned live product requirements document",
    icon: FilePenLine,
  },
  {
    action: "prototype",
    label: "Prototype brief",
    title: "Prepare a prototype feasibility brief. This does not run code or deploy",
    icon: FlaskConical,
  },
] as const;

/**
 * Internal operator console. It reads on open but never starts analysis merely
 * because it was opened: transcript export to the configured AI provider is a
 * deliberate Start action from the empty state below.
 */
export function SidecarPanel({ meeting, refreshSignal, onClose, extra, assistSlot }: Props) {
  const [desktop, setDesktop] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(min-width: 1920px)").matches,
  );

  useEffect(() => {
    // Arctic's transcript inspector already owns 320px from 1440px upward.
    // Keep Sidecar modal through 1728px so the app sidebar, reading canvas,
    // and speaker rail are never simultaneously squeezed by a second rail.
    const media = window.matchMedia("(min-width: 1920px)");
    const update = () => setDesktop(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const panel = (
    <SidecarContents
      meeting={meeting}
      refreshSignal={refreshSignal}
      onClose={onClose}
      extra={extra}
      assistSlot={assistSlot}
    />
  );

  if (desktop) return panel;

  return (
    <Dialog open onClose={onClose}>
      <DialogContent variant="drawer" aria-labelledby="sidecar-title">
        {panel}
      </DialogContent>
    </Dialog>
  );
}

function SidecarContents({ meeting, refreshSignal, onClose, extra, assistSlot }: Props) {
  const brand = useBrand();
  const [session, setSession] = useState<SidecarSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [view, setView] = useState<View>("guide");
  const [scopeKey, setScopeKey] = useState<ScopeKey>("gaps");
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null);
  const [primaryId, setPrimaryId] = useState<string | null>(null);
  const [command, setCommand] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const requestSeq = useRef(0);
  const sessionRef = useRef<SidecarSession | null>(null);
  const mutationInFlight = useRef(false);

  const acceptSession = useCallback((next: SidecarSession | null) => {
    const current = sessionRef.current;
    if (next && current && next.revision < current.revision) return false;
    sessionRef.current = next;
    setSession(next);
    return true;
  }, []);

  const load = useCallback(async (quiet = false) => {
    const seq = ++requestSeq.current;
    if (!quiet) setLoading(true);
    setLoadFailed(false);
    try {
      const next = await sidecarApi.get(meeting.id);
      if (seq !== requestSeq.current) return;
      if (mutationInFlight.current) return;
      acceptSession(next);
      if (!quiet) setActionError(null);
    } catch {
      if (seq === requestSeq.current && (!quiet || !sessionRef.current)) setLoadFailed(true);
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [acceptSession, meeting.id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (refreshSignal === 0) return;
    void load(true);
  }, [refreshSignal, load]);

  const activeNow = useMemo(
    () => rankSidecarInsights(session?.now ?? []).filter((insight) => insight.status === "active"),
    [session?.now],
  );
  const primary = activeNow.find((insight) => insight.id === primaryId) ?? firstActiveInsight(activeNow);

  // A streamed revision may add a higher-priority idea, but it must not swap
  // the card while the operator is reading it. Promote only when the current
  // card is gone/handled, or on the first useful result.
  useEffect(() => {
    if (primary?.id && primary.id !== primaryId) setPrimaryId(primary.id);
  }, [primary?.id, primaryId]);

  useEffect(() => {
    if (!session || session.status === "idle") return;
    const concerns = session.objections.filter((item) => item.status === "active").length;
    setAnnouncement(`Sidecar updated. ${concerns} developing ${concerns === 1 ? "concern" : "concerns"}.`);
  }, [session?.revision]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!session?.artifacts.length) {
      setSelectedArtifactId(null);
      return;
    }
    if (session.artifacts.some((artifact) => artifact.id === selectedArtifactId)) return;
    const prd = session.artifacts.find((artifact) => artifact.type === "live_prd");
    setSelectedArtifactId((prd ?? session.artifacts[0]).id);
  }, [session?.artifacts, selectedArtifactId]);

  const post = useCallback(
    async (payload: SidecarPostRequest, key: string, optimistic?: SidecarSession) => {
      if (pending) return;
      const before = session;
      let reconcileAfterFailure = false;
      // Invalidate a quiet SSE GET already in flight. Its snapshot may predate
      // this operator mutation and must never resurrect a dismissed card.
      ++requestSeq.current;
      mutationInFlight.current = true;
      setPending(key);
      setActionError(null);
      if (optimistic) acceptSession(optimistic);
      try {
        const next = await sidecarApi.update(meeting.id, payload);
        acceptSession(next);
        return next;
      } catch {
        // Roll back only if nothing newer landed while the request was in
        // flight. A committed server mutation can reach us over SSE even when
        // this POST's response is lost; restoring `before` then would revive a
        // handled card until the next signal.
        if (optimistic && sessionRef.current === optimistic) {
          sessionRef.current = before;
          setSession(before);
        }
        reconcileAfterFailure = true;
        setActionError("Sidecar couldn’t confirm that action. Review the refreshed state before trying again.");
        return null;
      } finally {
        mutationInFlight.current = false;
        setPending(null);
        // The server may have committed even if this tab lost the response.
        // Re-read after releasing the mutation guard so its SSE signal cannot
        // be the only reconciliation opportunity (it may have arrived while
        // the POST was still in flight and been intentionally discarded).
        if (reconcileAfterFailure) void load(true);
      }
    },
    [acceptSession, load, meeting.id, pending, session],
  );

  const runInsightAction = useCallback(
    async (insight: SidecarInsight, action: SidecarContextAction) => {
      const nextStatus: Partial<Record<SidecarContextAction, SidecarInsightStatus>> = {
        capture: "captured",
        mark_asked: "asked",
        mark_resolved: "resolved",
        dismiss: "dismissed",
      };
      const optimistic = nextStatus[action] && session
        ? updateInsightStatus(session, insight.id, nextStatus[action]!)
        : undefined;
      const result = await post(
        { type: "action", action, insightId: insight.id },
        `${action}:${insight.id}`,
        optimistic,
      );
      if (result && (action === "draft_response" || action === "explore")) {
        setView("artifacts");
      }
    },
    [post, session],
  );

  const runWorkerAction = useCallback(
    async (action: SidecarWorkerAction) => {
      const result = await post({ type: "action", action }, action);
      if (result && ["architecture", "estimate", "prototype", "live_prd"].includes(action)) {
        setView("artifacts");
      }
    },
    [post],
  );

  const sendCommand = useCallback(async () => {
    const trimmed = command.trim();
    if (!trimmed) return;
    const result = await post({ type: "command", command: trimmed }, "command");
    if (result) {
      setCommand("");
      setView("artifacts");
    }
  }, [command, post]);

  const active = !!session && session.status !== "idle";
  const specialistActionsEnabled = active && session?.status !== "failed";
  const activeObjections = rankSidecarInsights(session?.objections ?? []).filter(
    (insight) => insight.status === "active",
  );
  const selectedArtifact = session?.artifacts.find((artifact) => artifact.id === selectedArtifactId);

  return (
    <section
      id="meeting-sidecar"
      role="complementary"
      aria-label="Internal Sidecar operator console"
      className="flex h-full min-h-0 w-full shrink-0 flex-col bg-surface min-[1920px]:w-[410px] min-[1920px]:border-l min-[1920px]:border-border"
    >
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>

      <header className="shrink-0 border-b border-border px-4 pb-3 pt-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft">
            <BrainCircuit className="h-4 w-4 text-accent" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 id="sidecar-title" className="text-sm font-semibold text-foreground">
                {sidecarName(brand)}
              </h2>
              <span className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-1.5 py-0.5 text-xs font-medium text-muted">
                <Eye className="h-2.5 w-2.5" /> Internal
              </span>
            </div>
            <SidecarState state={session?.status} />
          </div>
          {active && session?.status !== "failed" && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                void post(
                  { type: session?.status === "paused" ? "resume" : "pause" },
                  session?.status === "paused" ? "resume" : "pause",
                )
              }
              disabled={pending !== null}
              loading={pending === "pause" || pending === "resume"}
              title={
                session?.status === "paused"
                  ? "Resume live analysis from the retained Sidecar state"
                  : "Pause live analysis and retain the current Sidecar state"
              }
            >
              {pending === "pause" || pending === "resume" ? null : session?.status === "paused" ? (
                <Play className="h-3.5 w-3.5" />
              ) : (
                <Pause className="h-3.5 w-3.5" />
              )}
              {session?.status === "paused" ? "Resume" : "Pause"}
            </Button>
          )}
          {session?.status === "failed" && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void post({ type: "refresh" }, "refresh")}
              disabled={pending !== null}
              loading={pending === "refresh"}
              title="Retry Sidecar analysis while retaining the last good state"
            >
              {pending !== "refresh" && <RefreshCw className="h-3.5 w-3.5" />}
              Retry
            </Button>
          )}
          <IconButton onClick={onClose} aria-label={`Close ${brand.assistantName ?? "Sidecar"}`}>
            <X className="h-4 w-4" />
          </IconButton>
        </div>

        {active && (
          <nav aria-label="Sidecar views" className="mt-3 grid grid-cols-3 rounded-lg bg-surface-2 p-0.5">
            <SidecarTab active={view === "guide"} onClick={() => setView("guide")}>
              Live guide
            </SidecarTab>
            <SidecarTab active={view === "scope"} onClick={() => setView("scope")}>
              Scope
            </SidecarTab>
            <SidecarTab active={view === "artifacts"} onClick={() => setView("artifacts")}>
              Artifacts{session?.artifacts.length ? ` · ${session.artifacts.length}` : ""}
            </SidecarTab>
          </nav>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* First, and outside both the `active` gate and the view switch (the
            same reasoning as `extra` below): a composed in-call capability
            must be reachable before Sidecar's own analysis is started — its
            pump doesn't need it — and a fixed position here keeps it mounted
            across tab switches, so its state survives them. */}
        {assistSlot && <div className="px-4 pt-4 empty:hidden">{assistSlot}</div>}
        {loading ? (
          <SidecarSkeleton />
        ) : loadFailed ? (
          <PanelError onRetry={() => void load()} />
        ) : !active ? (
          <StartSidecar
            transcriptStarted={meeting.transcript.length > 0}
            starting={pending === "start"}
            onStart={() => void post({ type: "start" }, "start")}
          />
        ) : view === "guide" ? (
          <>
            {session?.status === "failed" && (
              <AnalysisBanner
                tone="failed"
                text="Live analysis stopped. Your last good guidance is retained; retry when the provider is available."
              />
            )}
            {session?.status === "paused" && (
              <AnalysisBanner
                tone="paused"
                text="Live analysis is paused. Existing guidance and internal artifact actions remain available."
              />
            )}
            <GuideView
              session={session!}
              primary={primary}
              objections={activeObjections}
              pending={pending}
              onInsightAction={runInsightAction}
              onOpenScope={(key) => {
                if (key) setScopeKey(key);
                setView("scope");
              }}
              onOpenArtifacts={() => setView("artifacts")}
            />
          </>
        ) : view === "scope" ? (
          <ScopeView
            session={session!}
            scopeKey={scopeKey}
            pending={pending}
            onScopeKey={setScopeKey}
            onInsightAction={runInsightAction}
          />
        ) : (
          <ArtifactsView
            artifacts={session!.artifacts}
            selected={selectedArtifact}
            pending={pending}
            onSelect={setSelectedArtifactId}
            onCreate={(action) => void runWorkerAction(action)}
          />
        )}
        {/* Outside the view switch, and outside the `active` gate: a
            distribution capability composed here is available whatever the
            console is showing, and without having to start Sidecar's own
            analysis first — starting that is a separate, deliberate act that
            spends provider budget. */}
        {extra && <div className="px-3 pb-3 pt-2">{extra}</div>}
      </div>

      {active && (
        <footer className="shrink-0 border-t border-border bg-surface px-3 pb-3 pt-2.5">
          <div className="-mx-1 mb-2 flex gap-1 overflow-x-auto px-1 pb-0.5" aria-label="Sidecar actions">
            {QUICK_ACTIONS.map(({ action, label, title, icon: Icon }) => (
              <button
                key={action}
                type="button"
                onClick={() => void runWorkerAction(action)}
                disabled={!specialistActionsEnabled || pending !== null}
                title={title}
                className="fx-press inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border bg-surface-2 px-2 text-xs font-medium text-muted outline-none hover:bg-elevated hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50"
              >
                {pending === action ? (
                  <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" />
                ) : (
                  <Icon className="h-3 w-3" />
                )}
                {label}
              </button>
            ))}
          </div>
          <div className="flex items-end gap-1.5 rounded-lg border border-border bg-surface-2 p-1.5 focus-within:border-border-strong focus-within:ring-2 focus-within:ring-focus-ring">
            <textarea
              rows={1}
              value={command}
              onChange={(event) => setCommand(event.target.value)}
              maxLength={1500}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void sendCommand();
                }
              }}
              placeholder="Ask a worker to investigate…"
              aria-label="Ask a Sidecar worker"
              title="Enter to run, Shift+Enter for a new line"
              className="max-h-24 min-h-7 min-w-0 flex-1 resize-none bg-transparent px-1.5 py-1 text-xs leading-snug text-foreground outline-none placeholder:text-muted-foreground"
            />
            <IconButton
              variant="primary"
              className="h-7 w-7 shrink-0"
              onClick={() => void sendCommand()}
              disabled={!specialistActionsEnabled || !command.trim() || pending !== null}
              loading={pending === "command"}
              aria-label="Run Sidecar command"
            >
              {pending !== "command" && <Send className="h-3.5 w-3.5" />}
            </IconButton>
          </div>
          {actionError && (
            <p role="alert" className="mt-1.5 text-xs leading-relaxed text-danger">
              {actionError}
            </p>
          )}
          <p className="mt-1.5 flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>Internal drafts only · nothing is sent to participants, committed, or deployed</span>
            {command.length > 1200 && <span className="tabular-nums">{command.length}/1500</span>}
          </p>
        </footer>
      )}
    </section>
  );
}

function SidecarState({ state }: { state?: SidecarSession["status"] }) {
  if (!state || state === "idle") {
    return <p className="text-xs text-muted-foreground">Not running</p>;
  }
  if (state === "queued" || state === "analyzing") {
    return (
      <p className="inline-flex items-center gap-1 text-xs text-muted">
        <Loader2 className="h-2.5 w-2.5 animate-spin text-accent motion-reduce:animate-none" />
        {state === "queued" ? "Analysis queued" : "Analyzing the latest conversation"}
      </p>
    );
  }
  if (state === "failed") {
    return <p className="text-xs text-danger">Analysis needs attention</p>;
  }
  if (state === "paused") {
    return <p className="text-xs text-muted">Paused · current state retained</p>;
  }
  return (
    <p className="inline-flex items-center gap-1 text-xs text-muted">
      <Check className="h-2.5 w-2.5 text-success" />
      Sidecar active · up to date
    </p>
  );
}

function SidecarTab({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "rounded-md px-2 py-1.5 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus-ring",
        active ? "bg-surface text-foreground shadow-sm" : "text-muted hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function StartSidecar({
  transcriptStarted,
  starting,
  onStart,
}: {
  transcriptStarted: boolean;
  starting: boolean;
  onStart: () => void;
}) {
  return (
    <div className="flex h-full min-h-[420px] flex-col items-center justify-center px-7 py-10 text-center">
      <div className="relative mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-soft">
        <BrainCircuit className="h-6 w-6 text-accent" />
        <span className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full border-2 border-surface bg-success">
          <Eye className="h-2.5 w-2.5 text-white" />
        </span>
      </div>
      <h3 className="text-base font-semibold tracking-tight text-foreground">
        An internal second room for the call
      </h3>
      <p className="mt-2 max-w-[310px] text-xs leading-relaxed text-muted">
        Sidecar finds the next question, developing objections, scope gaps, and decisions while
        specialist workers prepare reviewable internal artifacts.
      </p>
      <div className="mt-5 max-w-[320px] rounded-lg border border-border bg-surface-2 p-3 text-left">
        <p className="flex items-start gap-2 text-xs leading-relaxed text-muted">
          <Icon name="bot" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
          If an AI provider is configured, starting Sidecar sends the meeting title, prior
          Sidecar state, and a bounded transcript window to it for analysis. Sidecar does not
          speak in the call or take external actions.
        </p>
      </div>
      <Button variant="primary" className="mt-5" onClick={onStart} loading={starting} loadingLabel="Starting Sidecar…">
        <Icon name="sparkles" className="h-4 w-4" />
        Start Sidecar
      </Button>
      <p className="mt-2 text-xs text-muted-foreground">
        {transcriptStarted
          ? "The transcript-so-far will be analyzed."
          : "Analysis begins when transcript text arrives."}
      </p>
    </div>
  );
}

function GuideView({
  session,
  primary,
  objections,
  pending,
  onInsightAction,
  onOpenScope,
  onOpenArtifacts,
}: {
  session: SidecarSession;
  primary: SidecarInsight | null;
  objections: SidecarInsight[];
  pending: string | null;
  onInsightAction: (insight: SidecarInsight, action: SidecarContextAction) => void;
  onOpenScope: (key?: ScopeKey) => void;
  onOpenArtifacts: () => void;
}) {
  return (
    <div className="space-y-5 px-4 py-4">
      <section aria-labelledby="sidecar-now-heading">
        <SectionHeading id="sidecar-now-heading" icon={Target} label="Now" />
        {primary ? (
          <PrimaryInsightCard insight={primary} pending={pending} onAction={onInsightAction} />
        ) : session.status === "queued" || session.status === "analyzing" ? (
          <AnalyzingCard />
        ) : (
          <QuietCard text="No intervention is important enough to interrupt the call right now." />
        )}
      </section>

      <section aria-labelledby="sidecar-objections-heading">
        <div className="mb-2 flex items-center justify-between gap-3">
          <SectionHeading id="sidecar-objections-heading" icon={Radar} label="Objection radar" />
          {objections.length > 0 && (
            <span className="text-xs text-muted-foreground">
              {objections.length} developing
            </span>
          )}
        </div>
        {objections.length ? (
          <div className="space-y-2">
            {objections.slice(0, 3).map((insight) => (
              <ObjectionCard
                key={insight.id}
                insight={insight}
                pending={pending}
                onAction={onInsightAction}
              />
            ))}
          </div>
        ) : (
          <QuietCard text="No active objections detected or generated yet." />
        )}
      </section>

      <section aria-labelledby="sidecar-scope-heading">
        <div className="mb-2 flex items-center justify-between">
          <SectionHeading id="sidecar-scope-heading" icon={Workflow} label="Scope guard" />
          <button
            type="button"
            onClick={() => onOpenScope()}
            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-xs font-medium text-accent-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            Open ledger <ChevronRight className="h-3 w-3" />
          </button>
        </div>
        <ScopeCounters counts={session.scope.counts} onSelect={onOpenScope} />
      </section>

      <WorkerStrip workers={session.workers} onOpenArtifacts={onOpenArtifacts} />
    </div>
  );
}

function SectionHeading({
  id,
  icon: Icon,
  label,
}: {
  id: string;
  icon: typeof Target;
  label: string;
}) {
  return (
    <h3 id={id} className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-widest text-muted-foreground">
      <Icon className="h-3 w-3 text-accent" /> {label}
    </h3>
  );
}

function PrimaryInsightCard({
  insight,
  pending,
  onAction,
}: {
  insight: SidecarInsight;
  pending: string | null;
  onAction: (insight: SidecarInsight, action: SidecarContextAction) => void;
}) {
  const asking = insight.kind === "next_question";
  return (
    <article className="rounded-xl border border-accent/30 bg-accent-soft/40 p-3.5 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <CertaintyBadge certainty={insight.certainty} />
        <PriorityLabel priority={insight.priority} />
      </div>
      <h4 className="mt-2.5 text-sm font-semibold leading-snug text-foreground">
        {insight.title}
      </h4>
      <p className="mt-1.5 text-xs leading-relaxed text-muted">{insight.body}</p>
      {insight.suggestion && (
        <div className="mt-3 rounded-lg border border-border bg-surface px-3 py-2.5">
          <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Suggested wording
          </p>
          <p className="text-xs font-medium leading-relaxed text-foreground">
            “{insight.suggestion}”
          </p>
        </div>
      )}
      <Evidence insight={insight} />
      <div className="mt-3 flex flex-wrap gap-1.5">
        {asking && (
          <CardAction
            label="Asked"
            icon={Check}
            busy={pending === `mark_asked:${insight.id}`}
            disabled={pending !== null}
            onClick={() => onAction(insight, "mark_asked")}
            primary
          />
        )}
        <CardAction
          label="Capture"
          icon={FilePenLine}
          busy={pending === `capture:${insight.id}`}
          disabled={pending !== null}
          onClick={() => onAction(insight, "capture")}
        />
        <CardAction
          label="Explore"
          icon={BrainCircuit}
          busy={pending === `explore:${insight.id}`}
          disabled={pending !== null}
          onClick={() => onAction(insight, "explore")}
        />
        <CardAction
          label="Dismiss"
          icon={X}
          busy={pending === `dismiss:${insight.id}`}
          disabled={pending !== null}
          onClick={() => onAction(insight, "dismiss")}
        />
      </div>
    </article>
  );
}

function ObjectionCard({
  insight,
  pending,
  onAction,
}: {
  insight: SidecarInsight;
  pending: string | null;
  onAction: (insight: SidecarInsight, action: SidecarContextAction) => void;
}) {
  return (
    <article className="rounded-lg border border-border bg-surface-2/50 p-3">
      <div className="flex items-center justify-between gap-2">
        <CertaintyBadge certainty={insight.certainty} />
        <PriorityLabel priority={insight.priority} />
      </div>
      <h4 className="mt-2 text-xs font-semibold leading-snug text-foreground">
        {insight.title}
      </h4>
      <p className="mt-1 line-clamp-3 text-xs leading-relaxed text-muted">{insight.body}</p>
      <Evidence insight={insight} compact />
      <div className="mt-2.5 flex flex-wrap gap-1">
        <CardAction
          label="Draft response"
          icon={MessageSquareText}
          busy={pending === `draft_response:${insight.id}`}
          disabled={pending !== null}
          onClick={() => onAction(insight, "draft_response")}
        />
        <CardAction
          label="Explore"
          icon={BrainCircuit}
          busy={pending === `explore:${insight.id}`}
          disabled={pending !== null}
          onClick={() => onAction(insight, "explore")}
        />
        <CardAction
          label="Resolve"
          icon={CircleCheckBig}
          busy={pending === `mark_resolved:${insight.id}`}
          disabled={pending !== null}
          onClick={() => onAction(insight, "mark_resolved")}
        />
        <CardAction
          label="Dismiss"
          icon={X}
          busy={pending === `dismiss:${insight.id}`}
          disabled={pending !== null}
          onClick={() => onAction(insight, "dismiss")}
        />
      </div>
    </article>
  );
}

function CardAction({
  label,
  icon: Icon,
  busy,
  disabled,
  onClick,
  primary,
}: {
  label: string;
  icon: typeof Check;
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
  primary?: boolean;
}) {
  return (
    <Button
      type="button"
      variant={primary ? "primary" : "secondary"}
      size="xs"
      onClick={onClick}
      disabled={disabled}
      loading={busy}
      className="gap-1 text-xs"
    >
      {!busy && <Icon className="h-3 w-3" />}
      {label}
    </Button>
  );
}

function CertaintyBadge({ certainty }: { certainty: SidecarCertainty }) {
  const meta = CERTAINTY[certainty];
  return (
    <span
      title={meta.explanation}
      className={cn(
        "inline-flex items-center rounded-full border px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wide",
        meta.className,
      )}
    >
      {meta.label}
    </span>
  );
}

function PriorityLabel({ priority }: { priority: SidecarInsight["priority"] }) {
  return (
    <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
      {priority} priority
    </span>
  );
}

function Evidence({ insight, compact = false }: { insight: SidecarInsight; compact?: boolean }) {
  const first = insight.evidence[0];
  if (!insight.rationale && !first) return null;
  return (
    <details className="group/evidence mt-2.5">
      <summary className="w-fit cursor-pointer rounded text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring">
        Why Sidecar surfaced this
      </summary>
      <div className={cn("mt-1.5 border-l-2 border-border pl-2.5 text-xs leading-relaxed text-muted", compact && "line-clamp-3")}>
        {insight.rationale && <p>{insight.rationale}</p>}
        {first?.quote && (
          <p className="mt-1 italic">
            “{first.quote}”
            {(first.speaker || first.t != null) && (
              <span className="ml-1 not-italic text-muted-foreground">
                {first.speaker ?? "Transcript"}
                {first.t != null ? `, ${formatTimecode(first.t)}` : ""}
              </span>
            )}
          </p>
        )}
      </div>
    </details>
  );
}

function ScopeCounters({
  counts,
  onSelect,
}: {
  counts: SidecarSession["scope"]["counts"];
  onSelect: (key: ScopeKey) => void;
}) {
  return (
    <div className="grid grid-cols-4 gap-1.5">
      {(Object.keys(SCOPE_META) as ScopeKey[]).map((key) => {
        const meta = SCOPE_META[key];
        const Icon = meta.icon;
        return (
          <button
            key={key}
            type="button"
            onClick={() => onSelect(key)}
            title={`${counts[key]} ${meta.label.toLowerCase()}`}
            className="fx-press rounded-lg border border-border bg-surface-2/60 px-1.5 py-2 text-center outline-none hover:bg-elevated focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <Icon className={cn("mx-auto mb-1 h-3.5 w-3.5", meta.tone)} />
            <span className="block text-base font-semibold tabular-nums text-foreground">{counts[key]}</span>
            <span className="block truncate text-xs text-muted-foreground">{meta.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function ScopeView({
  session,
  scopeKey,
  pending,
  onScopeKey,
  onInsightAction,
}: {
  session: SidecarSession;
  scopeKey: ScopeKey;
  pending: string | null;
  onScopeKey: (key: ScopeKey) => void;
  onInsightAction: (insight: SidecarInsight, action: SidecarContextAction) => void;
}) {
  const items = rankSidecarInsights(session.scope[scopeKey]).filter(
    (insight) => insight.status === "active",
  );
  const meta = SCOPE_META[scopeKey];
  return (
    <div className="px-4 py-4">
      <ScopeCounters
        counts={session.scope.counts}
        onSelect={(key) => onScopeKey(key)}
      />
      <div className="mt-5 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-foreground">Active {meta.label.toLowerCase()}</h3>
        <span className="text-xs text-muted-foreground">
          {items.length} open
        </span>
      </div>
      {items.length ? (
        <div className="mt-2 space-y-2">
          {items.map((insight) => (
            <article key={insight.id} className="rounded-lg border border-border bg-surface-2/50 p-3">
              <div className="flex items-center justify-between gap-2">
                <CertaintyBadge certainty={insight.certainty} />
                <PriorityLabel priority={insight.priority} />
              </div>
              <h4 className="mt-2 text-xs font-semibold text-foreground">{insight.title}</h4>
              <p className="mt-1 text-xs leading-relaxed text-muted">{insight.body}</p>
              <Evidence insight={insight} compact />
              <div className="mt-2.5 flex flex-wrap gap-1">
                <CardAction
                  label="Capture"
                  icon={FilePenLine}
                  busy={pending === `capture:${insight.id}`}
                  disabled={pending !== null}
                  onClick={() => onInsightAction(insight, "capture")}
                />
                <CardAction
                  label="Explore"
                  icon={BrainCircuit}
                  busy={pending === `explore:${insight.id}`}
                  disabled={pending !== null}
                  onClick={() => onInsightAction(insight, "explore")}
                />
                <CardAction
                  label="Resolve"
                  icon={CircleCheckBig}
                  busy={pending === `mark_resolved:${insight.id}`}
                  disabled={pending !== null}
                  onClick={() => onInsightAction(insight, "mark_resolved")}
                />
                <CardAction
                  label="Dismiss"
                  icon={X}
                  busy={pending === `dismiss:${insight.id}`}
                  disabled={pending !== null}
                  onClick={() => onInsightAction(insight, "dismiss")}
                />
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="mt-2">
          <QuietCard text={`No active ${meta.label.toLowerCase()} in the current scope.`} />
        </div>
      )}
    </div>
  );
}

function ArtifactsView({
  artifacts,
  selected,
  pending,
  onSelect,
  onCreate,
}: {
  artifacts: SidecarArtifact[];
  selected?: SidecarArtifact;
  pending: string | null;
  onSelect: (id: string) => void;
  onCreate: (action: SidecarWorkerAction) => void;
}) {
  if (!artifacts.length) {
    return (
      <div className="flex h-full min-h-[360px] flex-col items-center justify-center px-6 text-center">
        <Fox moment="empty" />
        <h3 className="mt-3 text-sm font-semibold text-foreground">No working artifacts yet</h3>
        <p className="mt-1.5 max-w-[280px] text-xs leading-relaxed text-muted">
          Turn the confirmed conversation into a versioned PRD, architecture analysis, estimate,
          or prototype feasibility brief.
        </p>
        <Button
          variant="secondary"
          size="sm"
          className="mt-4"
          onClick={() => onCreate("live_prd")}
          disabled={pending !== null}
          loading={pending === "live_prd"}
        >
          {pending !== "live_prd" && <FilePenLine className="h-4 w-4 text-accent" />}
          Build live PRD
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-full flex-col">
      <div className="flex gap-1.5 overflow-x-auto border-b border-border px-4 py-2.5">
        {artifacts.map((artifact) => (
          <button
            key={artifact.id}
            type="button"
            onClick={() => onSelect(artifact.id)}
            aria-current={selected?.id === artifact.id ? "page" : undefined}
            className={cn(
              "fx-press inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
              selected?.id === artifact.id
                ? "border-accent bg-accent-soft text-accent-ink"
                : "border-border bg-surface-2 text-muted hover:text-foreground",
            )}
          >
            <ArtifactIcon type={artifact.type} />
            {humanizeSidecarType(artifact.type)}
          </button>
        ))}
      </div>
      {selected && (
        <article className="px-4 py-4">
          <div className="flex items-start justify-between gap-3 border-b border-border pb-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wider text-accent-ink">
                {humanizeSidecarType(selected.type)} · revision {selected.revision}
              </p>
              <h3 className="mt-1 text-base font-semibold leading-snug text-foreground">
                {selected.title}
              </h3>
            </div>
            <ArtifactStatus status={selected.status} />
          </div>
          {selected.status === "failed" ? (
            <p className="mt-4 rounded-lg border border-danger/20 bg-danger/10 p-3 text-xs text-danger">
              This draft could not be prepared. Run the action again when the provider is available.
            </p>
          ) : artifactBody(selected) ? (
            <div className="mt-4 text-xs [&_p]:text-xs [&_li]:text-xs">
              <Markdown source={artifactBody(selected)} />
            </div>
          ) : (
            <AnalyzingCard />
          )}
          {selected.type === "prototype_brief" && (
            <p className="mt-4 rounded-lg border border-border bg-surface-2 p-2.5 text-xs leading-relaxed text-muted">
              This is a feasibility brief and build plan. No repository was changed, code executed,
              preview published, or deployment made.
            </p>
          )}
        </article>
      )}
    </div>
  );
}

function ArtifactIcon({ type }: { type: SidecarArtifact["type"] }) {
  const Icon = type === "architecture"
    ? DraftingCompass
    : type === "estimate"
      ? ListChecks
      : type === "prototype_brief"
        ? FlaskConical
        : type === "response" || type === "follow_up"
          ? MessageSquareText
          : FilePenLine;
  return <Icon className="h-3 w-3" />;
}

function ArtifactStatus({ status }: { status: SidecarArtifact["status"] }) {
  const meta = {
    draft: { label: "Draft", className: "bg-warning/10 text-warning" },
    ready: { label: "Ready", className: "bg-success/10 text-success" },
    failed: { label: "Failed", className: "bg-danger/10 text-danger" },
  }[status];
  return (
    <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-xs font-medium", meta.className)}>
      {meta.label}
    </span>
  );
}

function WorkerStrip({
  workers,
  onOpenArtifacts,
}: {
  workers: SidecarSession["workers"];
  onOpenArtifacts: () => void;
}) {
  const visible = workers.filter((worker) => worker.status !== "idle").slice(0, 4);
  if (!visible.length) return null;
  return (
    <section aria-labelledby="sidecar-workers-heading">
      <div className="mb-2 flex items-center justify-between">
        <SectionHeading id="sidecar-workers-heading" icon={Bot} label="Workers" />
        <button
          type="button"
          onClick={onOpenArtifacts}
          className="rounded px-1 py-0.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          View output
        </button>
      </div>
      <div className="rounded-lg border border-border bg-surface-2/40 px-3 py-1">
        {visible.map((worker) => (
          <div key={worker.id} className="flex items-center gap-2 border-b border-border/60 py-2 last:border-0">
            <WorkerState status={worker.status} />
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
              {worker.label}
            </span>
            <span className="max-w-[150px] truncate text-xs text-muted-foreground">
              {worker.message ?? humanizeSidecarType(worker.status)}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

function WorkerState({ status }: { status: SidecarSession["workers"][number]["status"] }) {
  if (status === "running" || status === "queued") {
    return <Loader2 className="h-3 w-3 shrink-0 animate-spin text-accent motion-reduce:animate-none" aria-label={status} />;
  }
  if (status === "failed") {
    return <span className="h-2 w-2 shrink-0 rounded-full bg-danger" aria-label="Failed" />;
  }
  return <Check className="h-3 w-3 shrink-0 text-success" aria-label="Done" />;
}

function AnalyzingCard() {
  return (
    <div className="rounded-lg border border-border bg-surface-2/50 p-3">
      <div className="flex items-center gap-2 text-xs font-medium text-muted">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-accent motion-reduce:animate-none" />
        Reading the latest conversation…
      </div>
      <div className="mt-3 space-y-2">
        <div className="shimmer h-2.5 w-5/6 rounded bg-surface-2 motion-reduce:animate-none" />
        <div className="shimmer h-2.5 w-3/5 rounded bg-surface-2 motion-reduce:animate-none" />
      </div>
    </div>
  );
}

function QuietCard({ text }: { text: string }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-border bg-surface-2/40 p-3 text-xs leading-relaxed text-muted">
      <CircleCheckBig className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
      {text}
    </div>
  );
}

function AnalysisBanner({
  tone,
  text,
}: {
  tone: "paused" | "failed";
  text: string;
}) {
  const Icon = tone === "paused" ? Pause : BadgeAlert;
  return (
    <div
      className={cn(
        "mx-4 mt-4 flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs leading-relaxed",
        tone === "failed"
          ? "border-danger/20 bg-danger/10 text-danger"
          : "border-border bg-surface-2 text-muted",
      )}
    >
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      {text}
    </div>
  );
}

function SidecarSkeleton() {
  return (
    <div className="space-y-5 px-4 py-5" aria-label="Loading Sidecar">
      <div className="space-y-2">
        <div className="shimmer h-2.5 w-16 rounded bg-surface-2 motion-reduce:animate-none" />
        <div className="shimmer h-32 rounded-xl bg-surface-2 motion-reduce:animate-none" />
      </div>
      <div className="space-y-2">
        <div className="shimmer h-2.5 w-24 rounded bg-surface-2 motion-reduce:animate-none" />
        <div className="shimmer h-24 rounded-lg bg-surface-2 motion-reduce:animate-none" />
      </div>
      <div className="grid grid-cols-4 gap-1.5">
        {[0, 1, 2, 3].map((key) => (
          <div key={key} className="shimmer h-16 rounded-lg bg-surface-2 motion-reduce:animate-none" />
        ))}
      </div>
    </div>
  );
}

function PanelError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex h-full min-h-[360px] flex-col items-center justify-center px-7 text-center">
      <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-danger/10">
        <BadgeAlert className="h-5 w-5 text-danger" />
      </div>
      <h3 className="mt-3 text-sm font-semibold text-foreground">Sidecar is out of reach</h3>
      <p className="mt-1 max-w-[270px] text-xs leading-relaxed text-muted">
        The meeting is unaffected. Check your connection and try loading the internal console again.
      </p>
      <Button variant="secondary" size="sm" className="mt-4" onClick={onRetry}>
        <RefreshCw className="h-3.5 w-3.5" /> Retry
      </Button>
    </div>
  );
}

function updateInsightStatus(
  session: SidecarSession,
  insightId: string,
  status: SidecarInsightStatus,
): SidecarSession {
  const update = (items: SidecarInsight[]) =>
    items.map((item) => (item.id === insightId ? { ...item, status } : item));
  return {
    ...session,
    now: update(session.now),
    objections: update(session.objections),
    scope: {
      ...session.scope,
      decisions: update(session.scope.decisions),
      assumptions: update(session.scope.assumptions),
      gaps: update(session.scope.gaps),
      contradictions: update(session.scope.contradictions),
    },
  };
}
