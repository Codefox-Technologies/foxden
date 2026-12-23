"use client";

import "./outbound.css";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf, refused } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { FlowCap, FlowPath } from "@/packages/brand/react/FlowPath";
import { SyncState } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Alert, ReadOnlyNote } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { InspectorHead, InspectorSection, InspectorText } from "@/components/inspector/parts";
import { StateMark } from "@/components/moments/StateMark";
import { EditorHead } from "@/components/shell/EditorChrome";
import type { SequenceSaveState } from "@/app/(app)/outreach/actions";
import { newStepId, stepDays, type SequenceDefinition, type SequenceStep, type SequenceStepKind } from "@/lib/outbound/definition";
import { definitionProblems } from "@/lib/outbound/problems";
import { sequenceSummary, stepLine } from "@/lib/outbound/summary";
import { SEQUENCE_COPY } from "@/lib/outbound/words";
import type { PreviewPerson } from "./EmailPreview";
import { sequenceReadNodes, STEP_ICON, stepTitle } from "./flow";
import { SequenceSettings, type SequenceSettingsValue } from "./SequenceSettings";
import { StartDialog } from "./StartDialog";
import { waitingWords } from "@/lib/outward/words";
import { watchMedia } from "@/components/shell/media";
import { AddStepChooser, StepInspector } from "./StepInspector";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

export interface SequenceEditorCheck {
  blocking: string[];
  advice: string[];
  /** The version print of the saved draft (or the live version): Start and Publish send it. */
  fingerprint: string;
}

const NARROW = "(max-width: 899px)";
const subscribe = watchMedia(NARROW);

function newStep(kind: SequenceStepKind, first: boolean): SequenceStep {
  const id = newStepId();
  switch (kind) {
    case "email":
      return first ? { id, kind, after_days: 0, thread: "new", subject: "", body: "Hi {{first_name|there}},\n\n" } : { id, kind, after_days: 3, thread: "same", subject: null, body: "Hi {{first_name|there}},\n\n" };
    case "call":
      return { id, kind, after_days: 2, note: "" };
    case "linkedin":
      return { id, kind, after_days: first ? 0 : 2, action: "connect", text: "", due_within_days: 3 };
    case "whatsapp":
      return { id, kind, after_days: 2, template: { name: "", language: "en_US" }, variables: {} };
    case "task":
      return { id, kind, after_days: 2, words: "", due_within_days: 2 };
  }
}

/**
 * The sequence editor (DESIGN 12.5): the steps down one path (the library's FlowPath, editable: insert, move, remove)
 * between what lets people in and what stops them, beside the inspector for what is chosen (a step, an insert point, or
 * the sequence's settings), and under it Before it starts. Everything changes one definition in the browser; Save sends
 * it with the revision it was drawn from. Then, for a person who can manage the app, Start or Publish changes, bound to
 * the version print the server answered. On a phone it says so and lists the steps.
 */
export function SequenceEditor({
  id,
  initial,
  started,
  waiting,
  hasDraft,
  manage,
  mailboxes,
  person,
  check,
  save,
  start,
  publish,
  discard,
  notices,
  controls,
}: {
  id: string;
  initial: { settings: SequenceSettingsValue; definition: SequenceDefinition; revision: number };
  started: boolean;
  waiting: boolean;
  hasDraft: boolean;
  manage: boolean;
  mailboxes: Array<{ id: string; address: string; owner: string; sending: boolean }>;
  person: PreviewPerson;
  check: SequenceEditorCheck;
  save: (id: string, input: { revision: number; name?: string; description?: string; definition?: unknown; dailyNew?: number; ruleEntries?: boolean; timeZone?: string }) => Promise<SequenceSaveState>;
  start: Run;
  publish: Run;
  discard: (id: string) => Promise<ActionState>;
  notices?: ReactNode;
  /** Duplicate and Archive, before it starts: once it has, they are on the sequence's page. */
  controls?: ReactNode;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const narrow = useSyncExternalStore(subscribe, () => window.matchMedia(NARROW).matches, () => false);
  const [def, setDef] = useState(initial.definition);
  const [settings, setSettings] = useState(initial.settings);
  const [revision, setRevision] = useState(initial.revision);
  const [kept, setKept] = useState(() => JSON.stringify([initial.settings, initial.definition]));
  const [sel, setSel] = useState<string>(() => initial.definition.steps[0]?.id ?? "settings");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const refusalAt = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refusal) refusalAt.current?.focus();
  }, [refusal]);
  const dirty = JSON.stringify([settings, def]) !== kept;

  // Leaving with changes unsaved asks first (the browser's question on close, ours on a link inside Growth).
  useEffect(() => {
    if (!dirty) return;
    const stay = (event: BeforeUnloadEvent) => event.preventDefault();
    const away = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      const to = new URL(link.href, window.location.href);
      if (to.origin !== window.location.origin || (to.pathname === window.location.pathname && to.search === window.location.search)) return;
      event.preventDefault();
      event.stopPropagation();
      void confirm({ title: "Leave without saving?", message: "Your changes to this sequence are not saved. Leave, and they are lost.", confirmLabel: "Leave", cancelLabel: "Stay", tone: "danger" }).then((ok) => {
        if (ok) {
          window.removeEventListener("beforeunload", stay);
          router.push(`${to.pathname}${to.search}${to.hash}`);
        }
      });
    };
    window.addEventListener("beforeunload", stay);
    document.addEventListener("click", away, true);
    return () => {
      window.removeEventListener("beforeunload", stay);
      document.removeEventListener("click", away, true);
    };
  }, [dirty, confirm, router]);

  const problems = useMemo(() => definitionProblems(def), [def]);
  const flagged = new Set(problems.filter((p) => p.block && p.stepId).map((p) => p.stepId!));
  const days = stepDays(def);
  const index = def.steps.findIndex((s) => s.id === sel);
  const step = index >= 0 ? def.steps[index]! : null;

  const choose = setSel;

  async function doSave(): Promise<boolean> {
    setBusy(true);
    try {
      const done = await answerOf(save(id, { revision, name: settings.name, description: settings.description, definition: def, dailyNew: settings.dailyNew, ruleEntries: settings.ruleEntries, timeZone: settings.timeZone }));
      if (done.error) {
        setRefusal(refused(done));
        return false;
      }
      setRefusal(null);
      setRevision(done.revision ?? revision);
      setKept(JSON.stringify([settings, def]));
      toast(done.notice ?? "Saved.", { tone: "success" });
      router.refresh();
      return true;
    } finally {
      setBusy(false);
    }
  }

  function remove(stepId: string) {
    const before = def;
    const gone = def.steps.find((s) => s.id === stepId);
    if (!gone) return;
    setDef({ ...def, steps: def.steps.filter((s) => s.id !== stepId) });
    if (sel === stepId) setSel("settings");
    toast(`Removed "${stepTitle(gone)}".`, { action: { label: "Undo", onClick: () => setDef(before) } });
  }

  function move(stepId: string, by: -1 | 1) {
    const i = def.steps.findIndex((s) => s.id === stepId);
    const j = i + by;
    if (i < 0 || j < 0 || j >= def.steps.length) return;
    const steps = [...def.steps];
    [steps[i], steps[j]] = [steps[j]!, steps[i]!];
    // The first step goes on Day 1: whichever comes first waits 0 days.
    steps[0] = { ...steps[0]!, after_days: 0 };
    setDef({ ...def, steps });
  }

  const insertAt = /^insert:(\d+)$/.exec(sel);
  let title: string;
  let body: ReactNode;
  let head: { icon: Parameters<typeof InspectorHead>[0]["icon"]; kicker: string; title: string; tone?: "accent" | "ink" };
  if (insertAt) {
    const at = Number(insertAt[1]);
    title = "Add a step";
    head = { icon: "plus", kicker: "Add a step", title: `At place ${at + 1}` };
    body = (
      <AddStepChooser
        where={at === 0 ? "First, on Day 1." : `After step ${at}.`}
        first={at === 0}
        onAdd={(kind) => {
          const made = newStep(kind, at === 0);
          const steps = [...def.steps.slice(0, at), made, ...def.steps.slice(at)];
          if (at === 0 && steps[1]) steps[1] = { ...steps[1], after_days: Math.max(steps[1].after_days, 2) };
          setDef({ ...def, steps });
          setSel(made.id);
        }}
      />
    );
  } else if (sel === "settings") {
    title = "Sequence settings";
    head = { icon: "settings", kicker: "Sequence", title: settings.name || "Settings" };
    body = <SequenceSettings def={def} setDef={setDef} value={settings} set={setSettings} mailboxes={mailboxes} />;
  } else if (step) {
    title = stepLine(step, days[index]!);
    head = { icon: STEP_ICON[step.kind], kicker: stepLine(step, days[index]!), title: stepTitle(step), tone: step.kind === "email" ? "accent" : undefined };
    body = <StepInspector key={step.id} step={step} index={index} person={person} onChange={(next) => setDef({ ...def, steps: def.steps.map((s) => (s.id === step.id ? next : s)) })} />;
  } else {
    title = "Choose a step";
    head = { icon: "route", kicker: "Sequence", title: settings.name || "Choose a step" };
    body = <InspectorText>Choose a step to change it, or add one between two.</InspectorText>;
  }

  const blocking = dirty ? problems.filter((p) => p.block).map((p) => p.sentence) : check.blocking;
  const advice = dirty ? problems.filter((p) => !p.block).map((p) => p.sentence) : check.advice;
  const before = (
    <section className="growth-stack-tight" aria-label="Before it starts">
      <h3 className="growth-ins-label">Before it starts</h3>
      {blocking.length === 0 && advice.length === 0 ? <p className="growth-muted">Nothing stops it.</p> : null}
      {blocking.length ? (
        <ul className="growth-notes growth-outreach-blocking">
          {blocking.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      ) : null}
      {advice.length ? (
        <ul className="growth-notes">
          {advice.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      ) : null}
      {dirty ? <InspectorText>Unsaved: the mailboxes and the link to Phone are checked again when you save.</InspectorText> : null}
    </section>
  );

  const inspector = (
    <>
      <InspectorHead icon={head.icon} kicker={head.kicker} title={head.title} tone={head.tone} />
      <InspectorSection>{body}</InspectorSection>
      <InspectorSection>{before}</InspectorSection>
      {!manage && !waiting ? (
        <InspectorSection>
          <ReadOnlyNote title={started ? "A person who can manage it publishes a change" : "A person who can manage it starts it"}>Save your work; they {started ? "publish it" : "start it"} from here.</ReadOnlyNote>
        </InspectorSection>
      ) : null}
    </>
  );

  const path = (
    <div className="growth-outreach-path">
      <FlowPath
        label={`${settings.name}: its steps`}
        nodes={sequenceReadNodes(def, (s) => (flagged.has(s.id) ? "warning" : undefined))}
        selected={step ? step.id : null}
        onSelect={choose}
        editable
        onInsert={({ index: at }) => choose(`insert:${at}`)}
        onMove={move}
        onRemove={remove}
        labels={{ insert: "Add a step", moveUp: "Move up", moveDown: "Move down", remove: "Remove" }}
        start={<FlowCap icon="user-plus" markTone="ink" title="People you add" detail={`Up to ${settings.dailyNew} start a day`} selected={sel === "settings"} onSelect={() => choose("settings")} />}
        finish={<FlowCap icon="flag" title="It stops" detail="When they reply, book or opt out" />}
      />
    </div>
  );

  const release =
    manage && !waiting ? (
      <StartDialog
        kind={started ? "publish" : "start"}
        name={settings.name}
        steps={def.steps.map((s, i) => stepLine(s, days[i]!))}
        fingerprint={check.fingerprint}
        action={started ? publish : start}
        disabled={dirty || check.blocking.length > 0 || (started && !hasDraft)}
        why={dirty ? "Save first." : (check.blocking[0] ?? (started && !hasDraft ? "Nothing is changed yet." : null))}
      />
    ) : null;

  const status = busy ? <SyncState tone="busy" /> : dirty ? <span className="growth-muted">Unsaved changes</span> : <SyncState tone="saved" />;

  if (narrow) {
    return (
      <div className="growth-stack growth-outreach-phone">
        <EditorHead name={settings.name} state={<StateMark state={waiting ? "waiting" : started ? "sending" : "draft"} label={waiting ? waitingWords(manage) : started ? "Sending" : "Draft"} />} />
        <Alert tone="info" title={SEQUENCE_COPY.phone}>
          {sequenceSummary(def)}.
        </Alert>
        <FlowPath label={`${settings.name}: its steps`} nodes={sequenceReadNodes(def)} />
      </div>
    );
  }

  return (
    <div className="growth-outreach-screen">
      <EditorHead
        name={settings.name || SEQUENCE_COPY.untitled}
        state={<StateMark state={waiting ? "waiting" : started ? "sending" : "draft"} label={waiting ? waitingWords(manage) : started ? (hasDraft ? "Sending, a change drafted" : "Sending") : "Draft"} />}
        figures={<SummaryFigures text={sequenceSummary(def)} />}
        saved={status}
        actions={
          <>
            <Button size="sm" variant="ghost" onClick={() => choose("settings")} leading={<Icon name="settings" />} aria-pressed={sel === "settings"}>
              Settings
            </Button>
            {controls}
            {started && hasDraft && !waiting ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  const ok = await confirm({ title: "Discard this change?", message: "The live version runs on as it is. What you drafted is thrown away.", confirmLabel: "Discard it", cancelLabel: "Keep it", tone: "danger" });
                  if (!ok) return;
                  const done = await answerOf(discard(id));
                  if (done?.error) toastError("Not discarded", done.error);
                  else {
                    toast(done?.notice ?? "Discarded.", { tone: "success" });
                    router.refresh();
                  }
                }}
              >
                Discard this change
              </Button>
            ) : null}
            <Button size="sm" variant={dirty || !release ? "primary" : "secondary"} onClick={() => void doSave()} loading={busy} disabled={!dirty} leading={<Icon name="save" />}>
              Save
            </Button>
            {dirty ? null : release}
          </>
        }
      />
      {notices || refusal ? (
        <div className="growth-outreach-notices">
          {notices}
          {refusal ? (
            <Alert ref={refusalAt} tone="danger" title="Not saved" live="assertive" onDismiss={() => setRefusal(null)} dismissLabel="Dismiss">
              {refusal}
            </Alert>
          ) : null}
        </div>
      ) : null}
      <div className="growth-outreach-live">
        {path}
        <aside className="growth-inspector" aria-label={title}>
          {inspector}
        </aside>
      </div>
    </div>
  );
}

/** The bar's figures: the step count always, the days and mailboxes where the bar has room for them (a wide screen). */
function SummaryFigures({ text }: { text: string }) {
  const cut = text.indexOf(", ");
  if (cut < 0) return <span>{text}</span>;
  return (
    <span>
      {text.slice(0, cut)}
      <span className="growth-editor-head-more">{text.slice(cut)}</span>
    </span>
  );
}
