"use client";

import { useEffect, useRef, useState, useTransition, type FormEvent, type ReactNode, type RefObject } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { CardBody, CardHeader, CardSep } from "@/packages/brand/react/Card";
import { RadioCards, Switch } from "@/packages/brand/react/Choice";
import { Button, Card, Chip, Select } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field, Fieldset } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, NumberInput } from "@/packages/brand/react/inputs";
import { Accordion } from "@/packages/brand/react/Navigation";
import { Alert } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import roomStyles from "@/components/rooms/rooms.module.css";
import type { PartTone, Wait } from "./brain-state";
import { countPastCallsAction, setBrainIdentityAction, setBrainPartAction, setReportReaderAction, setSpaceBrainAction, startPastCallsAction, stopPastCallsAction } from "./brain-actions";

/**
 * Settings, Brain's controls (BrainSettings.tsx draws the page). Each part is one card: its switch and state first,
 * one line on what it does and one on who can read what it makes, what it waits for, then its options (only while it
 * is on), and a More holding its limits and every sentence the old screen said, word for word.
 *
 * A switch or a choice takes effect when it is flipped, as a settings switch does; typed values wait for Save. Both
 * post the whole part through `setBrainPartAction`, exactly as the one Save did: every option's field is in the form
 * whether or not it is shown, because the action reads an absent box as off. A switch that lets more people read
 * something asks first (`useConfirm`), saying who. A refusal puts the switch back and says why in the card.
 */

const CHIP: Record<PartTone, { tone: "success" | "neutral" | "warning"; words: string }> = {
  on: { tone: "success", words: "On" },
  off: { tone: "neutral", words: "Off" },
  waiting: { tone: "warning", words: "Waiting" },
};

/** A state chip: the word carries the state, the colour only repeats it. */
function StateChip({ tone, words }: { tone: PartTone; words?: string }) {
  return <Chip tone={CHIP[tone].tone}>{words ?? CHIP[tone].words}</Chip>;
}

/** A value the server owns that a control may change ahead of it: follows the server whenever it answers anew. */
function useServerValue<T>(value: T): [T, (next: T) => void] {
  const [held, setHeld] = useState(value);
  useEffect(() => setHeld(value), [value]);
  return [held, setHeld];
}

/** Posts a part's form to `setBrainPartAction`, edited first; a refusal runs `undo` and is shown in the card. */
function usePartPost(formId: string) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);
  const post = (edit: (data: FormData) => void = () => {}, undo: () => void = () => {}, submitter?: HTMLElement | null) => {
    const form = document.getElementById(formId);
    if (!(form instanceof HTMLFormElement) || pending) return;
    const data = new FormData(form, submitter ?? undefined);
    edit(data);
    setError(null);
    start(async () => {
      let state: ActionState;
      try {
        state = await setBrainPartAction({}, data);
      } catch {
        state = { error: "Could not change the brain. Try again." };
      }
      if (state.error) {
        undo();
        setError(state.error);
        toastError("The settings were not saved", new Error(state.error));
      } else if (state.notice) toast(state.notice, { tone: "success" });
    });
  };
  return { post, pending, error, errorRef };
}

const setBox = (name: string, on: boolean) => (data: FormData) => (on ? data.set(name, "on") : data.delete(name));

export interface Confirmation {
  title: string;
  message: string;
  confirmLabel: string;
  tone?: "primary" | "danger";
}

/** One switch inside a part's form, posted when flipped; asks first when `ask` is given for turning it on. */
function PartSwitch({ name, checked, label, description, ask, post }: {
  name: string;
  checked: boolean;
  label: ReactNode;
  description?: ReactNode;
  ask?: Confirmation | null;
  post: ReturnType<typeof usePartPost>["post"];
}) {
  const confirm = useConfirm();
  const [on, setOn] = useServerValue(checked);
  return (
    <Switch
      name={name}
      checked={on}
      label={label}
      description={description}
      labelPosition="left"
      onCheckedChange={async (next) => {
        if (next && ask && !(await confirm(ask))) return;
        setOn(next);
        post(setBox(name, next), () => setOn(!next));
      }}
    />
  );
}

export interface ListenOptionsView {
  calls: "shared" | "matched";
  callLines: { shared: { label: string; does: string; who: string }; matched: { label: string; does: string; who: string } };
  /** Asked before going back to shared calls only, when it forgets calls held (null: nothing to forget). */
  forgetAsk: Confirmation | null;
  makeSpaces: boolean;
  makeLabel: string;
  makeLines: { does: string; who: string };
  /** What switching it on would do now, from the calls waiting (null when nothing waits for it). */
  makeEffect: string | null;
  unmatchedSpaceId: string | null;
  spaces: Array<{ id: string; name: string }>;
  unmatchedLines: { does: string; who: string };
  unmatchedEffect: string | null;
  folder: string;
  waitingDays: number;
}

export interface MomentRow {
  id: string;
  name: string;
  does: string;
  who: string;
  /** The moment's own option, whatever the part's switch says. */
  on: boolean;
  tone: PartTone;
  /** What it waits for, or its last result, in one line; with where to put it right. */
  status: string;
  fix: { label: string; href: string } | null;
  /** Another part it acts through, while that part cannot let it (shown whatever else it waits for). */
  needs: { words: string; href: string } | null;
  /** Withdrawals that could not be done yet, in words. */
  withdrawals: string[];
}

export interface PartView {
  capability: string;
  title: string;
  /** The organisation's word for the spaces the brain files into (lib/brain/settings.ts `brainWords`). */
  space: string;
  tone: PartTone;
  on: boolean;
  does: string;
  who: string;
  waits: Wait[];
  /** What switching it on would do now, where the server knows (null otherwise). */
  onEffect: string | null;
  lastRun: string | null;
  cap: number;
  defaultCap: number;
  /** Who-lines of the choices already made inside it that let more people read: asked when the part is switched on. */
  widening: string[];
  listen?: ListenOptionsView;
  followup?: { onQuestion: boolean; onFinished: boolean; quietHours: number };
  garden?: { cadence: "daily" | "weekly"; weekday: number; hour: number; aiFixes: boolean; openMax: number; suggest: boolean };
  page?: { onCall: boolean; onSent: boolean; daily: boolean; showStage: boolean; stageWho: string; stageEffect: string | null };
  moments?: MomentRow[];
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`);

/**
 * One part of the brain for the organisation (BrainSettings.tsx). `extra` is the part's own server-drawn status (calls
 * waiting, past calls, this round); `details` is everything the old screen said about it, word for word, under More;
 * `moreForm` is a form of its own that belongs under More too (briefings' timing).
 */
export function BrainPartForm({ view, extra, extraTitle, details, moreForm }: { view: PartView; extra?: ReactNode; extraTitle?: string; details: ReactNode; moreForm?: ReactNode }) {
  const v = view;
  const formId = `brain-form-${v.capability}`;
  const titleId = `brain-${v.capability}-title`;
  const doesId = `brain-${v.capability}-does`;
  const whoId = `brain-${v.capability}-who`;
  const { post, pending, error, errorRef } = usePartPost(formId);
  const [on, setOn] = useServerValue(v.on);
  const confirm = useConfirm();
  const tone: PartTone = on === v.on ? v.tone : on ? (v.waits.length ? "waiting" : "on") : "off";

  const hasOptions = !!(v.listen || v.followup || v.garden || v.page || v.moments);

  const flipPart = async (next: boolean) => {
    if (next && v.widening.length && !(await confirm({ title: `Switch ${v.title} on?`, message: v.widening.join(" "), confirmLabel: "Switch on", tone: "primary" }))) return;
    setOn(next);
    post(setBox("on", next), () => setOn(!next));
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    post(undefined, undefined, (event.nativeEvent as SubmitEvent).submitter);
  };

  return (
    <Card aria-busy={pending || undefined}>
      <form id={formId} onSubmit={submit}>
        <input type="hidden" name="capability" value={v.capability} />
        <CardHeader
          as="h3"
          title={
            <>
              <span id={titleId}>{v.title}</span> <StateChip tone={tone} />
            </>
          }
          actions={<Switch name="on" checked={on} aria-labelledby={titleId} aria-describedby={`${doesId} ${whoId}`} onCheckedChange={(next) => void flipPart(next)} />}
          subtitle={<span id={doesId}>{v.does}</span>}
        >
          <p className="fx-hint" id={whoId}>
            <Icon name="users" size={14} /> {v.who}
          </p>
          {v.lastRun && <p className="fx-hint">{v.lastRun}</p>}
        </CardHeader>
        {(error || (on && tone === "waiting") || (!on && (v.waits.length > 0 || v.onEffect))) && (
          <CardBody>
            <div className="lib-choices">
              {error && (
                <Alert ref={errorRef} tone="danger" size="sm" live="assertive" title="Not changed">
                  {error}
                </Alert>
              )}
              {on && tone === "waiting" && v.waits.map((w) => <WaitNote key={w.words} wait={w} />)}
              {!on && v.waits.length > 0 && (
                <p className="fx-hint">
                  <Icon name="warning" size={14} /> {`Switched on now, it would wait. ${v.waits.map((w) => w.words).join(" ")}`}
                </p>
              )}
              {!on && v.onEffect && <p className="fx-hint">{v.onEffect}</p>}
            </div>
          </CardBody>
        )}
        {/* A part's options are folded away until asked for (owner: every option of every part stood open,
            five screens of them). Native details, so they stay in the form and are sent with it, open or shut. */}
        {hasOptions && (
          <div className="fx-accordion-frame" hidden={!on}>
            <div className="fx-accordion" data-flush>
              <details className="fx-accordion-item">
                <summary className="fx-accordion-summary">
                  <Icon name="chevron-right" className="fx-accordion-chevron" />
                  <span className="fx-accordion-title">Options</span>
                  <span className="fx-accordion-meta">How it works here</span>
                </summary>
                <div className="fx-accordion-content">
                  <PartOptions view={v} post={post} />
                </div>
              </details>
            </div>
          </div>
        )}
      </form>
      {extra && (
        <div className="fx-accordion-frame">
          <div className="fx-accordion" data-flush>
            <details className="fx-accordion-item">
              <summary className="fx-accordion-summary">
                <Icon name="chevron-right" className="fx-accordion-chevron" />
                <span className="fx-accordion-title">{extraTitle ?? "Now"}</span>
              </summary>
              <div className="fx-accordion-content">{extra}</div>
            </details>
          </div>
        </div>
      )}
      <Accordion
        flush
        items={[
          {
            value: "more",
            title: "More",
            meta: "Limits and the full details",
            content: (
              <div className={roomStyles.settings}>
                <MoreFields view={v} formId={formId} pending={pending} />
                {moreForm}
                {details}
              </div>
            ),
          },
        ]}
      />
    </Card>
  );
}

/**
 * What a part waits for, and the one action that clears it. A missing agent stops every part at once and is said in
 * full at the top and in Who it acts as, so on each part it is one quiet line.
 */
function WaitNote({ wait }: { wait: Wait }) {
  if (wait.action?.href === "#brain-identity") {
    return (
      <p className="fx-hint">
        <Icon name="warning" size={14} /> {wait.words} <a className="fx-link" href={wait.action.href}>{wait.action.label}</a>
      </p>
    );
  }
  return (
    <Alert tone="warning" size="sm" live="off" title={wait.words} action={wait.action?.href ? <a className="fx-link" href={wait.action.href}>{wait.action.label}</a> : undefined}>
      {!wait.action?.href && wait.action?.label}
    </Alert>
  );
}

/** A part's options, as controls: each switch and choice posts when changed; a select waits for its Save. */
function PartOptions({ view: v, post }: { view: PartView; post: ReturnType<typeof usePartPost>["post"] }) {
  const confirm = useConfirm();
  const [calls, setCalls] = useServerValue(v.listen?.calls ?? "shared");
  const [cadence, setCadence] = useServerValue(v.garden?.cadence ?? "weekly");

  if (v.listen) {
    const l = v.listen;
    return (
      <>
        <CardSep />
        <CardBody>
          <RadioCards
            legend="Which calls arrive"
            name="calls"
            value={calls}
            options={(["shared", "matched"] as const).map((c) => ({ value: c, label: l.callLines[c].label, description: <OptionLines does={l.callLines[c].does} who={l.callLines[c].who} /> }))}
            onValueChange={async (next) => {
              if (next === calls) return;
              const ask: Confirmation | null =
                next === "matched"
                  ? { title: "Bring in every call matched to a company?", message: l.callLines.matched.who, confirmLabel: "Bring them in", tone: "primary" }
                  : l.forgetAsk;
              if (ask && !(await confirm(ask))) return;
              const was = calls;
              setCalls(next as "shared" | "matched");
              post((d) => d.set("calls", next), () => setCalls(was));
            }}
          />
        </CardBody>
        <CardSep />
        <CardBody>
          <PartSwitch
            name="makeSpaces"
            checked={l.makeSpaces}
            label={l.makeLabel}
            description={<OptionLines does={l.makeLines.does} who={l.makeLines.who} effect={l.makeSpaces ? null : l.makeEffect} />}
            ask={{ title: `${l.makeLabel}?`, message: l.makeLines.who, confirmLabel: "Switch on", tone: "primary" }}
            post={post}
          />
        </CardBody>
        <CardSep />
        <CardBody>
          <Field label="Calls with no company go to" hint={<OptionLines does={l.unmatchedLines.does} who={l.unmatchedLines.who} effect={l.unmatchedSpaceId ? null : l.unmatchedEffect} />}>
            <Select name="unmatchedSpaceId" defaultValue={l.unmatchedSpaceId ?? ""}>
              <option value="">Nowhere: they wait, then are forgotten</option>
              {l.spaces.map((sp) => (
                <option key={sp.id} value={sp.id}>{sp.name}</option>
              ))}
            </Select>
          </Field>
          <div>
            <Button type="submit" size="sm">Save</Button>
          </div>
        </CardBody>
      </>
    );
  }
  if (v.followup) {
    return (
      <>
        <CardSep />
        <CardBody>
          <Fieldset legend="Draft a reply">
            <PartSwitch name="onQuestion" checked={v.followup.onQuestion} label="When a reader asks a question" description="Drafted in the question's reply box." post={post} />
            <PartSwitch name="onFinished" checked={v.followup.onFinished} label="When a reader has read every item" description="Drafted on the room's Activity tab when their visit ends." post={post} />
          </Fieldset>
        </CardBody>
      </>
    );
  }
  if (v.garden) {
    const g = v.garden;
    return (
      <>
        <CardSep />
        <CardBody>
          <Fieldset legend="When it tends">
            <div className="lib-row">
            <Segmented
              label="How often"
              name="cadence"
              value={cadence}
              options={[
                { value: "weekly", label: "Weekly" },
                { value: "daily", label: "Daily" },
              ]}
              onValueChange={(next) => {
                const was = cadence;
                setCadence(next as "daily" | "weekly");
                post((d) => d.set("cadence", next), () => setCadence(was));
              }}
            />
            </div>
            <div className="lib-row">
              <div hidden={cadence !== "weekly"}>
                <Field label="Day">
                  <Select name="weekday" defaultValue={String(g.weekday)}>
                    {WEEKDAYS.map((d, i) => (
                      <option key={d} value={i + 1}>{d}</option>
                    ))}
                  </Select>
                </Field>
              </div>
              <Field label="From">
                <Select name="hour" defaultValue={String(g.hour)}>
                  {HOURS.map((h, i) => (
                    <option key={h} value={i}>{h}</option>
                  ))}
                </Select>
              </Field>
            </div>
            <div>
              <Button type="submit" size="sm">Save</Button>
            </div>
          </Fieldset>
        </CardBody>
        <CardSep />
        <CardBody>
          <Fieldset legend="What it may do">
            <PartSwitch name="aiFixes" checked={g.aiFixes} label="Correct pages that newer pages contradict" description="Uses AI. Off, such pages are only listed." post={post} />
            <PartSwitch name="suggest" checked={g.suggest} label="Suggest links and merges" description="A person accepts or turns down each one." post={post} />
          </Fieldset>
        </CardBody>
      </>
    );
  }
  if (v.page) {
    const p = v.page;
    return (
      <>
        <CardSep />
        <CardBody>
          <Fieldset legend="Update the page">
            <PartSwitch name="onCall" checked={p.onCall} label="After a call is filed" post={post} />
            <PartSwitch name="onSent" checked={p.onSent} label="After a version is sent" post={post} />
            <PartSwitch name="daily" checked={p.daily} label="Once a day, if anything changed" post={post} />
          </Fieldset>
        </CardBody>
        <CardSep />
        <CardBody>
          <PartSwitch
            name="showStage"
            checked={p.showStage}
            label="Show the deal's stage"
            description={<OptionLines does="Writes each deal's stage in Fennec, and whether it was won or lost, on the page." who={p.stageWho} effect={p.stageEffect} />}
            ask={{ title: "Show the deal's stage?", message: p.stageWho, confirmLabel: "Show it", tone: "primary" }}
            post={post}
          />
        </CardBody>
      </>
    );
  }
  if (v.moments) {
    return (
      <>
        {v.moments.map((m) => (
          <div key={m.id} id={`brain-moment-${m.id}`}>
            <CardSep />
            <CardBody>
              <PartSwitch
                name={`moment:${m.id}`}
                checked={m.on}
                label={m.name}
                description={<OptionLines does={m.does} who={m.who} />}
                ask={{ title: `Switch on ${m.name}?`, message: m.who, confirmLabel: "Switch on", tone: "primary" }}
                post={post}
              />
              <p className="fx-hint">
                <StateChip tone={m.tone} words={m.tone === "on" ? "Listening" : undefined} /> {m.status}{" "}
                {m.fix && <a className="fx-link" href={m.fix.href}>{m.fix.label}</a>}
              </p>
              {m.needs && m.needs.words !== m.status && (
                <p className="fx-hint">
                  {m.needs.words} <a className="fx-link" href={m.needs.href}>Go to it</a>
                </p>
              )}
              {m.withdrawals.map((w) => (
                <p key={w} className="fx-hint">{w}</p>
              ))}
            </CardBody>
          </div>
        ))}
      </>
    );
  }
  return null;
}

/** An option's two lines (what it does, who can read it) and, where known, what switching it on would do now. */
function OptionLines({ does, who, effect }: { does: string; who: string; effect?: string | null }) {
  return (
    <>
      {does}
      <br />
      <Icon name="users" size={12} /> {who}
      {effect && (
        <>
          <br />
          <strong>{effect}</strong>
        </>
      )}
    </>
  );
}

/** A part's typed limits, under More: in its form by the `form` attribute, since More sits outside it, saved together. */
function MoreFields({ view: v, formId, pending }: { view: PartView; formId: string; pending: boolean }) {
  return (
    <Fieldset legend="Limits">
      {v.listen && (
        <>
          <Field label="Folder for call pages" hint={`Made in each ${v.space} the first time a call is filed there. Renaming it there later is fine.`}>
            <Input form={formId} name="folder" defaultValue={v.listen.folder} maxLength={200} />
          </Field>
          <Field label="Days a call waits for its space" hint="A call Fennec cannot place yet is asked about again, then forgotten after these days.">
            <NumberInput form={formId} name="waitingDays" min={1} max={90} defaultValue={String(v.listen.waitingDays)} />
          </Field>
        </>
      )}
      {v.followup && (
        <Field label="Hours between drafts for one reader" hint="At most one draft a reader is made on its own in this time. Asking for one on the Activity tab is never held back. 0 holds nothing.">
          <NumberInput form={formId} name="quietHours" min={0} max={168} defaultValue={String(v.followup.quietHours)} />
        </Field>
      )}
      {v.garden && (
        <Field label="Most suggestions waiting in one space" hint="The gardener suggests no more while this many wait for review. Where AI writes, its certain fixes wait for nobody.">
          <NumberInput form={formId} name="openMax" min={1} max={100} defaultValue={String(v.garden.openMax)} />
        </Field>
      )}
      <Field label="Most steps in one run" hint="A step is one page written or one call to the AI. A run stops at its cap and says so in its log.">
        <NumberInput form={formId} name="cap" min={1} max={500} defaultValue={String(v.cap)} placeholder={String(v.defaultCap)} />
      </Field>
      <div>
        <Button type="submit" form={formId} size="sm" loading={pending}>Save</Button>
      </div>
    </Fieldset>
  );
}

/** A form's refusal, said in a toast as well as beside its button. */
const refused = (title: string) => (state: { error?: string }) => toastError(title, new Error(state.error));

/** Which agent the brain acts as: an agent of the organisation, saved with its own button. */
export function BrainIdentityForm({ agents, current }: { agents: Array<{ id: string; name: string; email: string }>; current: string | null }) {
  if (!agents.length) return null;
  return (
    <ActionForm action={setBrainIdentityAction} className="lib-stack lib-settings-form" onError={refused("The agent was not saved")} onSuccess={(state) => state.notice && toast(state.notice, { tone: "success" })} renderMessage={(m) => (m.tone === "error" ? <Alert ref={m.ref as RefObject<HTMLDivElement>} tone="danger" size="sm" live="assertive">{m.text}</Alert> : null)}>
      <Field label={current ? "Change who it acts as" : "Choose who it acts as"}>
        <Select name="userId" defaultValue={current ?? ""}>
          {!current && <option value="">Choose an agent</option>}
          {agents.map((a) => (
            <option key={a.id} value={a.id}>{`${a.name} (${a.email})`}</option>
          ))}
        </Select>
      </Field>
      <div>
        <Button type="submit" size="sm">Save</Button>
      </div>
    </ActionForm>
  );
}

/** The daily report: an agent of the organisation chosen to read it, with the picker "Who it acts as" uses. */
export function BrainReportForm({ agents }: { agents: Array<{ id: string; name: string; email: string }> }) {
  if (!agents.length) return null;
  return (
    <ActionForm action={setReportReaderAction} className="lib-stack lib-settings-form" onError={refused("The agent was not chosen")} onSuccess={(state) => state.notice && toast(state.notice, { tone: "success" })} renderMessage={(m) => (m.tone === "error" ? <Alert ref={m.ref as RefObject<HTMLDivElement>} tone="danger" size="sm" live="assertive">{m.text}</Alert> : null)}>
      <input type="hidden" name="reads" value="on" />
      <Field label="Choose an agent to read it">
        <Select name="userId" defaultValue="" required>
          <option value="">Choose an agent</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>{`${a.name} (${a.email})`}</option>
          ))}
        </Select>
      </Field>
      <div>
        <Button type="submit" size="sm">Let it read the report</Button>
      </div>
    </ActionForm>
  );
}

/** Takes the daily report away from one agent, from its next call. */
export function BrainReportRemove({ userId, name }: { userId: string; name: string }) {
  return (
    <ActionForm action={setReportReaderAction} onError={refused("The agent was not removed")} onSuccess={(state) => state.notice && toast(state.notice, { tone: "success" })}>
      <input type="hidden" name="userId" value={userId} />
      <Button type="submit" size="sm" aria-label={`Remove ${name} from the daily report`}>Remove</Button>
    </ActionForm>
  );
}

/** Loading past calls from Arctic (cards/listen.tsx): count first, then a person starts it; stop at any time. */
export function PastCallsForms({ load }: { load: { id: string; status: string; total: number } | null }) {
  const counted = load?.status === "counted";
  const running = load?.status === "running";
  return (
    <div className="lib-stack">
      {counted && (
        <div className="lib-row">
          <ActionForm action={startPastCallsAction} onError={refused("Loading did not start")}>
            <input type="hidden" name="loadId" value={load.id} />
            <Button type="submit" variant="primary" size="sm">{`Load ${load.total} ${load.total === 1 ? "call" : "calls"}`}</Button>
          </ActionForm>
          <ActionForm action={stopPastCallsAction} onError={refused("The count was not discarded")}>
            <Button type="submit" size="sm">Discard the count</Button>
          </ActionForm>
        </div>
      )}
      {running && (
        <ActionForm action={stopPastCallsAction} onError={refused("Loading did not stop")}>
          <Button type="submit" size="sm">Stop loading</Button>
        </ActionForm>
      )}
      {!running && (
        <ActionForm action={countPastCallsAction} className="lib-stack" onError={refused("The calls were not counted")}>
          <Field label="Count calls from" hint="Only calls that started on or after this day. Empty: every call Arctic holds.">
            <Input type="date" name="since" />
          </Field>
          <div>
            <Button type="submit" size="sm">{counted ? "Count again" : "Count past calls"}</Button>
          </div>
        </ActionForm>
      )}
    </div>
  );
}
