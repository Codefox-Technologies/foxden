"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf, refused } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Drawer, DrawerHeader, useConfirm } from "@/packages/brand/react/Dialog";
import { FlowCap } from "@/packages/brand/react/FlowPath";
import { SyncState } from "@/packages/brand/react/Frame";
import { SuiteHead } from "@/packages/brand/react/SuiteHead";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { Alert, ReadOnlyNote } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import type { SaveState } from "@/app/(app)/journeys/actions";
import { ancestors, checkDefinition, findStep, hasLanes, JOURNEY_LIMITS, placeOf, places, type JourneyDefinition, type Step, type StepKind } from "@/lib/journeys/definition";
import { insertStep, laneOf, moveStep, newStep, removeStep, replaceStep, stripDocuments } from "@/lib/journeys/edit";
import { STEP_KINDS } from "@/lib/journeys/kinds";
import { describeEffects, exitWords, goalWords, JOURNEY_COPY, KIND_LABELS, stepWords, triggerWords, type Names } from "@/lib/journeys/words";
import { InspectorFigures, InspectorHead, InspectorSection, InspectorText } from "@/components/inspector/parts";
import { figure } from "@/lib/audience/words";
import { OPENED_AT_LEAST } from "@/lib/tracking/words";
import { StateMark } from "@/components/moments/StateMark";
import { EditorHead } from "@/components/shell/EditorChrome";
import { BeforeItStarts } from "./BeforeItStarts";
import { canvasNodes, triggerTitle, type StepNumbers } from "./canvas-nodes";
import { JourneyCanvas } from "./JourneyCanvas";
import { LeavesInspector, SettingsInspector, TriggerInspector, type EditorLists } from "./JourneySettings";
import { PublishDialog } from "./PublishDialog";
import { waitingWords } from "@/lib/outward/words";
import { AddStepChooser, StepInspector } from "./StepInspector";
import { EmptyEmailsDrawer, type EmptyEmailsProps } from "@/components/studio/EmptyEmailsDrawer";
import { watchMedia } from "@/components/shell/media";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

export interface EditorCheck {
  blocking: string[];
  advice: string[];
  cohort: number | null;
  changes: string[];
  /** What it does beyond sending email. */
  effects: string[];
  /** Each email step whose ready translations go live with it (round C's languages). */
  languages?: string[];
  positions: { move: number; stay: number } | null;
  fingerprint: string;
}

/** Narrow enough that the inspector is a drawer over the path: the width at which the library's split stacks. */
const NARROW = "(max-width: 899px)";
const subscribe = watchMedia(NARROW);

/**
 * The journey editor: the path (FlowPath, editable) beside the inspector for what is chosen (what starts it, a step, an
 * insert point, when they leave and the goal, or the settings), and under the inspector Before it starts. Everything
 * changes one definition in the browser; Save sends it to `updateJourney` with the revision it was drawn from, the
 * saved emails without their designs (a save keeps each one's own). Then, for a person who can manage the app, Start
 * journey or Publish changes, with the numbers the server checked. On a phone the inspector is a drawer.
 */
export function JourneyEditor({
  id,
  initial,
  started,
  waiting,
  hasDraft,
  manage,
  lists,
  refs,
  previews,
  check,
  mailOn,
  save,
  sendTest,
  start,
  publish,
  discard,
  numbers = null,
  notices,
  controls,
  emptyEmails,
}: {
  id: string;
  initial: { name: string; description: string; definition: JourneyDefinition; revision: number };
  started: boolean;
  waiting: boolean;
  hasDraft: boolean;
  manage: boolean;
  lists: EditorLists;
  refs: Record<string, string>;
  previews: Record<string, string>;
  check: EditorCheck | null;
  mailOn: boolean;
  save: (id: string, input: { revision: number; name?: string; description?: string; definition?: unknown }) => Promise<SaveState>;
  sendTest: (id: string, stepId: string, input: Record<string, never>) => Promise<ActionState>;
  start: Run;
  publish: Run;
  discard: (id: string) => Promise<ActionState>;
  /** What each step of the live version has done, for a started journey: drawn on the steps a change keeps. */
  numbers?: Readonly<Record<string, StepNumbers>> | null;
  /** What needs a person, under the head (a change asked for through a tool). */
  notices?: ReactNode;
  /** Duplicate and Archive, before it starts: once it has, they are on the journey's page. */
  controls?: ReactNode;
  /** Studio-2: "2 emails have nothing in them" with Draft the empty emails, while the studio would draft. */
  emptyEmails?: Omit<EmptyEmailsProps, "dirty" | "revision">;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const narrow = useSyncExternalStore(subscribe, () => window.matchMedia(NARROW).matches, () => false);
  const [def, setDef] = useState(initial.definition);
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [revision, setRevision] = useState(initial.revision);
  const [kept, setKept] = useState(() => JSON.stringify([initial.name, initial.description, initial.definition]));
  const [saved, setSaved] = useState(() => new Set(places(initial.definition).map((p) => p.step.id)));
  const [sel, setSel] = useState<string>(() => initial.definition.steps[0]?.id ?? "trigger");
  const [drawer, setDrawer] = useState(false);
  // A phone opens on the path with nothing chosen (its move and remove bar would sit over the first step); a tap chooses.
  const [tapped, setTapped] = useState(false);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const refusalAt = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refusal) refusalAt.current?.focus();
  }, [refusal]);
  const dirty = JSON.stringify([name, description, def]) !== kept;

  // Leaving with changes unsaved asks first: the browser's own question when the tab closes or reloads, and ours on a
  // click of a link inside Growth (the rail, the breadcrumbs), which the browser does not see as leaving.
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
      void confirm({ title: "Leave without saving?", message: "Your changes to this journey are not saved. Leave, and they are lost.", confirmLabel: "Leave", cancelLabel: "Stay", tone: "danger" }).then((ok) => {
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

  const names: Names = useMemo(() => {
    const labels = new Map(places(def).map((p) => [p.step.id, p.step.label]));
    const ref = (rid: string) => refs[rid] ?? "a record that is no longer here";
    return {
      ref,
      topic: (tid) => (tid ? ref(tid) : "a topic not chosen yet"),
      form: (fid) => (fid ? ref(fid) : "a form not chosen yet"),
      segment: (sid) => refs[sid] ?? "a segment that is no longer here",
      step: (sid) => labels.get(sid) ?? "an email that is no longer in the journey",
      member: (mid) => refs[mid] ?? JOURNEY_COPY.memberGone,
      destination: (did) => (did ? (refs[did] ?? "a destination that is no longer here") : "nowhere yet"),
      destinationHost: (did) => (did ? (lists.destinations.find((d) => d.id === did)?.host ?? null) : null),
      sequence: (qid) => (qid ? (refs[qid] ?? "a sequence that is no longer here") : "not chosen yet"),
      zone: def.time_zone,
    };
  }, [def, refs, lists.destinations]);
  const problems = useMemo(() => checkDefinition(def), [def]);
  const flagged = new Set(problems.filter((p) => p.level === "fix" && p.stepId).map((p) => p.stepId!));
  const emails = places(def).flatMap((p) => (p.step.kind === "email" ? [{ id: p.step.id, label: p.step.label }] : []));
  const pickerLists = { ...lists, emails };
  // A phone has no chosen step until a tap: nothing is drawn chosen, and nothing acts on a step the person cannot see.
  const step = (!narrow || tapped) && sel.startsWith("stp_") ? findStep(def, sel) : null;

  function choose(next: string) {
    setSel(next);
    setTapped(true);
    if (narrow) setDrawer(true);
  }

  async function doSave(): Promise<boolean> {
    setBusy("save");
    try {
      const done = await answerOf(save(id, { revision, name, description, definition: stripDocuments(def, saved) }));
      if (done.error) {
        // Said where the save was pressed, and the focus taken there, so it is read before anything else.
        setRefusal(refused(done));
        return false;
      }
      setRefusal(null);
      setRevision(done.revision ?? revision);
      setKept(JSON.stringify([name, description, def]));
      setSaved(new Set(places(def).map((p) => p.step.id)));
      toast(done.notice ?? "Saved.", { tone: "success" });
      router.refresh();
      return true;
    } finally {
      setBusy(null);
    }
  }

  async function openEmail(stepId: string) {
    if ((dirty || !saved.has(stepId)) && !(await doSave())) return;
    router.push(`/journeys/${id}/emails/${stepId}`);
  }

  async function test(stepId: string) {
    if (dirty && !(await doSave())) return;
    setBusy("test");
    try {
      const done = await answerOf(sendTest(id, stepId, {}));
      if (done.error) toastError("No test went", done.error);
      else if (done.notice) toast(done.notice, { tone: "success" });
    } finally {
      setBusy(null);
    }
  }

  function remove(stepId: string) {
    const before = def;
    const gone = findStep(def, stepId);
    if (!gone) return;
    setDef(removeStep(def, stepId));
    if (sel === stepId) setSel("trigger");
    toast(`Removed "${gone.label}"${hasLanes(gone) ? (gone.kind === "split" ? " and its paths" : " and its lanes") : ""}.`, { action: { label: "Undo", onClick: () => setDef(before) } });
  }

  const insertAt = /^insert:(.*):(\d+)$/.exec(sel);
  let title: string;
  let body: ReactNode;
  let head: { icon: IconName; kicker: ReactNode; title: string; tone?: "accent" | "ink" };
  if (insertAt) {
    const lane = laneOf(insertAt[1] || null);
    const branch = lane ? findStep(def, lane.branchId) : null;
    // A split's lane is named by its path's label; an if / else's by yes or no.
    const laneName = lane && branch?.kind === "split" ? branch.lanes[lane.side === "a" ? 0 : 1].label : lane?.side === "yes" ? "yes" : "no";
    const depth = lane ? (placeOf(def, lane.branchId)?.depth ?? 0) + 1 : 0;
    const off: Partial<Record<StepKind, string>> = {};
    if (depth >= JOURNEY_LIMITS.depth) off.branch = off.split = `paths nest at most ${JOURNEY_LIMITS.depth} deep: add it further up.`;
    if (lists.topicsOffOnly) off.topic_on = "journeys may only take people off topics here (Settings, Sending).";
    if (!lists.fennec) off.fennec_task = "link Fennec first (Settings, Connections).";
    if (!lists.destinations.some((d) => d.on)) off.webhook = "a manager adds one on Settings, Connections.";
    title = "Add a step";
    head = { icon: "plus", kicker: "Add a step", title: lane && branch ? `In "${laneName}" of ${branch.label}` : "On the main path" };
    body = (
      <AddStepChooser
        disabled={off}
        onAdd={(kind, opts) => {
          const made = newStep(kind, def, opts);
          setDef(insertStep(def, lane, Number(insertAt[2]), made));
          setSel(made.id);
        }}
      />
    );
  } else if (sel === "trigger") {
    title = "What starts it";
    head = { icon: "zap", kicker: "Starts when", title: triggerTitle(triggerWords(def.trigger, names)), tone: "ink" };
    body = <TriggerInspector def={def} setDef={setDef} names={names} lists={pickerLists} started={started} />;
  } else if (sel === "leaves") {
    title = "When they leave, and the goal";
    head = { icon: "flag", kicker: "Leaves when", title: goalWords(def, names) ?? "At the end of the path" };
    body = <LeavesInspector def={def} setDef={setDef} names={names} lists={pickerLists} started={started} />;
  } else if (sel === "settings") {
    title = "Journey settings";
    head = { icon: "settings", kicker: "Journey", title: name || "Settings" };
    body = <SettingsInspector def={def} setDef={setDef} names={names} lists={pickerLists} started={started} name={name} description={description} setName={setName} setDescription={setDescription} />;
  } else if (step) {
    title = step.kind === "email" ? step.label : KIND_LABELS[step.kind];
    head = step.kind === "email" ? { icon: "mail", kicker: step.label, title: step.subject || "No subject yet", tone: "accent" } : step.kind === "fennec_task" ? { icon: STEP_KINDS[step.kind].icon, kicker: <span className="growth-jn-kicker-mark"><SuiteHead app="fennec" size={14} /> {KIND_LABELS[step.kind]}</span>, title: step.label } : { icon: STEP_KINDS[step.kind].icon, kicker: KIND_LABELS[step.kind], title: (step.kind === "branch" || step.kind === "split") && step.label !== KIND_LABELS[step.kind] ? step.label : stepWords(step, names) };
    body = (
      <StepInspector
        step={step}
        onChange={(next: Step) => setDef(replaceStep(def, step.id, next))}
        names={names}
        lists={pickerLists}
        emailsBefore={ancestors(def, step.id).flatMap((s) => (s.kind === "email" ? [{ id: s.id, label: s.label }] : []))}
        preview={previews[step.id] ?? null}
        saved={saved.has(step.id)}
        onEditEmail={() => openEmail(step.id)}
        onSendTest={() => test(step.id)}
        testing={busy === "test"}
        mailOn={mailOn}
        topicId={def.topic_id}
        journey={{ id, name }}
      />
    );
  } else {
    title = "Choose a step";
    head = { icon: "route", kicker: "Journey", title: name || "Choose a step" };
    body = <InspectorText>Choose a step on the path to change it, or add one between two.</InspectorText>;
  }

  const release =
    manage && check && !waiting ? (
      <PublishDialog
        kind={started ? "publish" : "start"}
        name={name}
        action={started ? publish : start}
        fingerprint={check.fingerprint}
        entrants={check.cohort}
        positions={check.positions}
        changes={check.changes}
        effects={check.effects}
        languages={check.languages ?? []}
        summary={summaryOf(check)}
        size="sm"
        disabled={dirty || check.blocking.length > 0 || (started && !hasDraft)}
        why={dirty ? "Save first." : check.blocking[0] ?? (started && !hasDraft ? "Nothing is changed yet." : null)}
      />
    ) : null;

  const inspector = (
    <>
      {narrow ? null : <InspectorHead icon={head.icon} kicker={head.kicker} title={head.title} tone={head.tone} />}
      <InspectorSection>{body}</InspectorSection>
      {step && numbers?.[step.id]?.email && numbers[step.id]!.email!.sent > 0 ? (
        <InspectorSection label="How it is doing, live">
          <InspectorFigures
            items={[
              { key: "sent", value: figure(numbers[step.id]!.email!.sent), label: "sent" },
              { key: "opened", value: figure(numbers[step.id]!.email!.opened), label: OPENED_AT_LEAST.toLowerCase() },
              { key: "clicked", value: figure(numbers[step.id]!.email!.clicked), label: "clicked, by people" },
            ]}
          />
        </InspectorSection>
      ) : null}
      <InspectorSection>
        <BeforeItStarts started={started} blocking={dirty ? problems.filter((p) => p.level === "fix").map((p) => p.sentence) : (check?.blocking ?? [])} advice={dirty ? problems.filter((p) => p.level === "advice").map((p) => p.sentence) : (check?.advice ?? [])} cohort={dirty ? null : (check?.cohort ?? null)} changes={dirty ? [] : (check?.changes ?? [])} positions={dirty ? null : (check?.positions ?? null)} effects={describeEffects(def, names, true)} />
        {dirty ? <InspectorText>Unsaved: what the server checks (the sender&apos;s domain, who would enter) is read again when you save.</InspectorText> : null}
      </InspectorSection>
      {!manage && !waiting ? (
        <InspectorSection>
          <ReadOnlyNote title={started ? "A person who can manage it publishes a change" : "A person who can manage it starts it"}>Save your work; they {started ? "publish it" : "start it"} from here or from the journey&apos;s page.</ReadOnlyNote>
        </InspectorSection>
      ) : null}
    </>
  );

  const canvas = (
    <JourneyCanvas
      label={`${name}: its path`}
      nodes={canvasNodes(def.steps, names, { numbers, tone: (s) => (flagged.has(s.id) ? "warning" : undefined) })}
      selected={step ? step.id : null}
      onSelect={choose}
      editable
      onInsert={({ laneId, index }) => choose(`insert:${laneId ?? ""}:${index}`)}
      onMove={(sid, by) => setDef(moveStep(def, sid, by))}
      onRemove={remove}
      labels={{ insert: "Add a step", moveUp: "Move up", moveDown: "Move down", remove: "Remove", emptyLane: "Nothing here: they go on below" }}
      start={<FlowCap icon="zap" markTone="ink" kicker="Starts when" title={triggerTitle(triggerWords(def.trigger, names))} selected={sel === "trigger"} onSelect={() => choose("trigger")} />}
      finish={<FlowCap icon="flag" kicker="Leaves when" title={goalWords(def, names) ?? "At the end of the path"} detail={exitWords(def, names).slice(0, -1).join(" ") || undefined} selected={sel === "leaves"} onSelect={() => choose("leaves")} />}
      // Said only to whoever cannot publish: a person who can sees Publish beside Save.
      note={manage ? undefined : started ? "A change is a draft until a person who can manage it publishes it" : "A draft until a person who can manage it starts it"}
    />
  );

  const status = busy === "save" ? <SyncState tone="busy" /> : dirty ? <span className="growth-muted">Unsaved changes</span> : started && !hasDraft ? <SyncState tone="saved">Up to date</SyncState> : <SyncState tone="saved" />;

  return (
    <div className="growth-journey-screen">
      <EditorHead
        name={name || "Untitled journey"}
        state={<StateMark state={waiting ? "waiting" : started ? "live" : "draft"} label={waiting ? waitingWords(manage) : started ? (hasDraft ? "Live, a change drafted" : "Live") : "Draft"} />}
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
                  const done = await answerOf(discard(id), "Discarded. The live version runs on as it is.");
                  if (done?.error) toastError("Not discarded", done.error);
                }}
              >
                Discard this change
              </Button>
            ) : null}
            <Button size="sm" variant={dirty || !release ? "primary" : "secondary"} onClick={() => void doSave()} loading={busy === "save"} disabled={!dirty} leading={<Icon name="save" />}>
              Save
            </Button>
            {dirty ? null : release}
          </>
        }
      />
      {notices || refusal || emptyEmails ? (
        <div className="growth-journey-notices">
          {notices}
          {emptyEmails ? <EmptyEmailsDrawer {...emptyEmails} dirty={dirty} revision={revision} /> : null}
          {refusal ? (
            <Alert ref={refusalAt} tone="danger" title="Not saved" live="assertive" onDismiss={() => setRefusal(null)} dismissLabel="Dismiss">
              {refusal}
            </Alert>
          ) : null}
        </div>
      ) : null}
      {narrow ? (
        <>
          {canvas}
          <Drawer open={drawer} onClose={() => setDrawer(false)} size="md" closeLabel="Close">
            <DrawerHeader title={title} />
            <div className="growth-inspector growth-inspector-sheet">{inspector}</div>
          </Drawer>
        </>
      ) : (
        <div className="growth-journey-live">
          {canvas}
          <aside className="growth-inspector" aria-label={title}>
            {inspector}
          </aside>
        </div>
      )}
    </div>
  );
}

function summaryOf(check: EditorCheck): string {
  const parts: string[] = [];
  if (check.cohort !== null) parts.push(`${check.cohort === 1 ? "1 person enters" : `${check.cohort.toLocaleString("en-GB")} people enter`} at once.`);
  if (check.positions && check.positions.move + check.positions.stay > 0) parts.push(`${check.positions.move} can move to the new path where they stand; ${check.positions.stay} finish as they started.`);
  if (!parts.length) parts.push("People enter as its trigger says, one at a time.");
  return parts.join(" ");
}

