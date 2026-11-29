"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { formatDateTime, formatRelativeTime } from "@codefox/shared/format";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { caught, toastRefusal } from "../failed";
import { Person } from "@/packages/brand/react/Avatar";
import { Field, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger, useConfirm } from "@/packages/brand/react/Dialog";
import { CardHeader } from "@/packages/brand/react/Card";
import { EmptyState } from "@/packages/brand/react/feedback";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { PlusIcon } from "@/components/icons";
import type { OpensFor } from "@/lib/db/schema";
import type { GateScreen, KindChoice, PersonRecords, StepCard } from "@/lib/rooms/gate/screens";
import { OPENS_FOR_WORDS } from "@/lib/rooms/gate/words";
import { addStepAction, decideAction, moveStepAction, publishTermsAction, removeStepAction, updateStepAction } from "@/app/(app)/rooms/[id]/gate/actions";
import rooms from "../rooms.module.css";
import styles from "./gate.module.css";
import { OpensForField } from "./steps/common";
import { STEP_FIELDS } from "./steps";
import { SendNewDocument } from "./steps/corsac-sign";

/**
 * A room's gate as its owner sets it (design §11.4): its steps in order, each of a kind
 * configured here, whom each opens the room for, and who is through. Asks waiting on a decision are at
 * the top of who is through. People who may only see the room see all of it without the controls.
 */

type Ctx = Pick<GateScreen, "docs" | "people" | "invitees" | "owner" | "dealLinked" | "deal">;

function Fields({ kind, title, config, ctx, opensFor }: { kind: KindChoice; title: string; config: Record<string, unknown> | null; ctx: Ctx; opensFor: OpensFor }) {
  const Kind = STEP_FIELDS[kind.kind];
  return (
    <>
      {Kind ? <Kind config={config} title={title} {...ctx} /> : null}
      <OpensForField choices={kind.opensFor.choices} value={opensFor} />
    </>
  );
}

function AddStep({ roomId, kinds: all, ctx }: { roomId: string; kinds: KindChoice[]; ctx: Ctx }) {
  // A kind whose source is not connected here (Corsac, Fennec) is not offered at all; one that is built but cannot be
  // passed here (a code by email, with no email) is shown, greyed out, with the reason, as Who can open it does.
  const kinds = all.filter((k) => k.connected);
  const [chosen, setChosen] = useState((kinds.find((k) => !k.blocked) ?? kinds[0])!.kind);
  const kind = kinds.find((k) => k.kind === chosen)!;
  return (
    <Dialog>
      <DialogTrigger className="fx-btn">
        <PlusIcon />
        <span>Add a step</span>
      </DialogTrigger>
      <DialogContent size="md" closeLabel="Close" aria-label="Add a step">
        <DialogTitle>Add a step</DialogTitle>
        <DialogDescription>It goes after the room's other steps. People take the steps in order; an item opens once they have taken the steps up to the one it opens after.</DialogDescription>
        <Field label="Kind of step" hint={kind.describe}>
          <Select value={chosen} onChange={(e) => setChosen(e.currentTarget.value)}>
            {kinds.map((k) => (
              <option key={k.kind} value={k.kind} disabled={!!k.blocked}>
                {k.blocked ? `${k.label} (${k.blocked.charAt(0).toLowerCase()}${k.blocked.slice(1).replace(/\.$/, "")})` : k.label}
              </option>
            ))}
          </Select>
        </Field>
        <ActionForm<ActionState> key={chosen} action={addStepAction.bind(null, roomId)} className={rooms.form} closeDialogOnSuccess onError={toastRefusal("The step was not added")}>
          <input type="hidden" name="kind" value={chosen} />
          <Fields kind={kind} title={kind.title} config={null} ctx={ctx} opensFor={kind.opensFor.default} />
          <div>
            <button type="submit" className="fx-btn fx-btn-primary">Add the step</button>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** A step's settings, opened from its row's actions menu. */
function EditStep({ roomId, step, kind, ctx, open, onOpenChange }: { roomId: string; step: StepCard; kind: KindChoice; ctx: Ctx; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" closeLabel="Close" aria-label={`Edit ${step.title}`}>
        <DialogTitle>{kind.label}</DialogTitle>
        <ActionForm<ActionState> action={updateStepAction.bind(null, roomId, step.id)} className={rooms.form} closeDialogOnSuccess onError={toastRefusal("The step was not saved")}>
          <Fields kind={kind} title={kind.title} config={step.config} ctx={ctx} opensFor={step.opensFor} />
          <div>
            <button type="submit" className="fx-btn fx-btn-primary">Save</button>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

function PublishTerms({ roomId, step }: { roomId: string; step: StepCard }) {
  if (!step.newer) return null;
  const label = `Publish version ${step.newer}`;
  return (
    <Dialog>
      <DialogTrigger className="fx-btn fx-btn-sm">{label}</DialogTrigger>
      <DialogContent size="sm" closeLabel="Close" aria-label={label}>
        <DialogTitle>{label} of the terms?</DialogTitle>
        <DialogDescription>
          Visitors read version {step.newer} from now on.{" "}
          {step.config.askAgain === true ? "Everyone who accepted an earlier version accepts this one before the items it opens do so again." : "Acceptances of earlier versions still stand."}
        </DialogDescription>
        <ActionForm<ActionState> action={publishTermsAction.bind(null, roomId, step.id)} className={rooms.form} closeDialogOnSuccess onError={toastRefusal("The terms were not published")}>
          <div>
            <button type="submit" className="fx-btn fx-btn-primary">Publish</button>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

function useRun() {
  const [pending, start] = useTransition();
  const run = (task: () => Promise<ActionState>) =>
    start(async () => {
      const done = await caught("That did not work", task());
      if (!done) return;
      if (done.error) toastError("That did not work", new Error(done.error));
      else if (done.notice) toast(done.notice, { tone: "success" });
    });
  return { pending, run };
}

/** A step of the gate, its moves, its settings and its removal in its row's one actions menu (den canon v9, 7.5). */
/** What removing a step does to the items that open after it (A's `removeStep`: the next live step takes them). */
function removalWords(opening: readonly string[], next: string | null, left: number): string {
  const base = "Nobody is asked it from now on. What people accepted, answered or were let in by under it stays on record.";
  if (!opening.length) return base;
  const names = opening.length === 1 ? opening[0] : `${opening.slice(0, -1).join(", ")} and ${opening.at(-1)}`;
  const one = opening.length === 1;
  const [it, opens, stays] = one ? ["it", "opens", "stays"] : ["they", "open", "stay"];
  const then = next ? `${it} ${opens} after "${next}" instead` : left ? `${it} ${opens} after every step left` : `${it} ${stays} locked for everyone until you choose when ${it} ${opens}`;
  return `${names} ${opens} after it: from now on ${then}. ${base}`;
}

function StepRow({ roomId, step, n, count, manage, kinds, ctx, opening, next }: { roomId: string; step: StepCard; n: number; count: number; manage: boolean; kinds: KindChoice[]; ctx: Ctx; opening: string[]; next: string | null }) {
  const [editing, setEditing] = useState(false);
  const kind = kinds.find((k) => k.kind === step.kind);
  return (
    <li className={rooms.row}>
      <span className={styles.position} aria-hidden="true">{n + 1}</span>
      <span className={rooms.rowMain}>
        <span className={rooms.rowTitle}>{step.title}</span>
        <span className={rooms.meta}>
          {step.summary} {ROW_OPENS_FOR[step.opensFor]}
        </span>
        {step.warning && <span className={styles.warning}>{step.warning}</span>}
      </span>
      {manage && (
        <span className={rooms.rowActions}>
          {step.kind === "accept-terms" && typeof step.config.pageId === "string" && (
            <Link className="fx-btn fx-btn-sm fx-btn-ghost" href={`/p/${step.config.pageId}`}>
              Edit the terms
            </Link>
          )}
          <PublishTerms roomId={roomId} step={step} />
          {step.resendable && <SendNewDocument roomId={roomId} step={step} />}
          <RowActions
            label={`Actions for ${step.title}`}
            actions={[
              { label: "Move up", run: () => moveStepAction(roomId, step.id, "up"), disabled: n === 0 },
              { label: "Move down", run: () => moveStepAction(roomId, step.id, "down"), disabled: n === count - 1 },
              { label: "Edit", run: () => setEditing(true), hidden: !kind },
              {
                label: "Remove",
                tone: "danger",
                confirm: { title: `Take "${step.title}" out of the gate?`, message: removalWords(opening, next, count - 1), confirmLabel: "Take it out", tone: "danger" },
                run: () => removeStepAction(roomId, step.id),
              },
            ]}
          />
          {kind && <EditStep roomId={roomId} step={step} kind={kind} ctx={ctx} open={editing} onOpenChange={setEditing} />}
        </span>
      )}
    </li>
  );
}

/** Who a step opens the room for, as its row says it. */
const ROW_OPENS_FOR: Record<keyof typeof OPENS_FOR_WORDS, string> = { everyone: "Done once, for everyone invited.", each_person: "Each person takes it." };

export function Requests({ roomId, waiting, manage }: { roomId: string; waiting: GateScreen["waiting"]; manage: boolean }) {
  const { pending, run } = useRun();
  const confirm = useConfirm();
  return (
    <section className={rooms.section} aria-labelledby="gate-requests">
      <h2 id="gate-requests" className={rooms.sectionTitle}>Asking to be let in</h2>
      <ul className={rooms.list} aria-label="Asking to be let in">
        {waiting.map((w) => (
          <li key={w.id} className={rooms.row} aria-busy={pending || undefined}>
            <span className={rooms.rowMain}>
              <Person name={w.name} detail={w.email} />
              <span className={rooms.meta}>
                {w.step} · asked {formatRelativeTime(w.askedAt)} · {w.approver} decides
              </span>
              {w.note && <span className={styles.note}>&ldquo;{w.note}&rdquo;</span>}
            </span>
            {manage || w.mine ? (
              <span className={rooms.rowActions}>
                <button type="button" className="fx-btn fx-btn-sm fx-btn-primary" disabled={pending} onClick={() => run(() => decideAction(roomId, w.id, "approved"))} aria-label={`Let ${w.name} in`}>Let in</button>
                <button
                  type="button"
                  className="fx-btn fx-btn-sm fx-btn-ghost"
                  disabled={pending}
                  aria-label={`Decline ${w.name}`}
                  onClick={async () => {
                    if (await confirm({ title: `Decline ${w.name}?`, message: "What this step opens stays locked for them, and they cannot ask again. You can let them in later from their row in Share.", confirmLabel: "Decline", tone: "danger" })) run(() => decideAction(roomId, w.id, "declined"));
                  }}
                >
                  Decline
                </button>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What one person did at the room's steps, opened from their row in People ("What they did at each step"). */
export function Records({ roomId, name, records, steps, decides, open, onOpenChange }: { roomId: string; name: string; records: PersonRecords; steps: StepCard[]; decides: (approverId: string) => boolean; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { pending, run } = useRun();
  const titled = (stepId: string) => steps.find((s) => s.id === stepId)?.title ?? "A step since removed";
  const empty = !records.acceptances.length && !records.verifications.length && !records.answers.length && !records.approvals.length;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" closeLabel="Close" aria-label={`What ${name} did at each step`}>
        <DialogTitle>What {name} did at each step</DialogTitle>
        {empty && <DialogDescription>Nothing yet.</DialogDescription>}
        <div className={styles.records}>
          {records.acceptances.map((a) => (
            <section key={a.id} className={styles.record}>
              <h3 className={styles.recordTitle}>{titled(a.stepId)}: accepted</h3>
              <p className={styles.recordLine}>
                Version {a.version}, {formatDateTime(a.acceptedAt)}. Typed &ldquo;{a.name}&rdquo; with {a.email} ({a.emailVerified ? "an address a code proved" : "the address they were invited at or gave, not proved by a code"}).
              </p>
              <p className={styles.recordLine}>Agreed to &ldquo;{a.statement}&rdquo;</p>
            </section>
          ))}
          {records.verifications.map((v) => (
            <section key={v.id} className={styles.record}>
              <h3 className={styles.recordTitle}>{titled(v.stepId)}: verified</h3>
              <p className={styles.recordLine}>{v.email}, {formatDateTime(v.verifiedAt)}.</p>
            </section>
          ))}
          {records.answers.map((r) => (
            <section key={r.id} className={styles.record}>
              <h3 className={styles.recordTitle}>{titled(r.stepId)}: answered {formatDateTime(r.answeredAt)}</h3>
              <dl className={styles.answers}>
                {r.answers.map((a) => (
                  <div key={a.id}>
                    <dt>{a.label}</dt>
                    <dd>{a.value || "No answer"}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          {records.approvals.map((a) => (
            <section key={a.id} className={styles.record} aria-busy={pending || undefined}>
              <h3 className={styles.recordTitle}>
                {titled(a.stepId)}: {a.decision === "approved" ? `let in by ${a.decidedByName ?? "someone"}` : a.decision === "declined" ? `declined by ${a.decidedByName ?? "someone"}` : "waiting"}
              </h3>
              <p className={styles.recordLine}>
                Asked {formatDateTime(a.askedAt)}
                {a.decidedAt ? `, decided ${formatDateTime(a.decidedAt)}` : ""}.{a.note ? ` Their note: "${a.note}"` : ""}
              </p>
              {a.decision && decides(a.approverId) && (
                <div>
                  <button type="button" className="fx-btn fx-btn-sm" disabled={pending} onClick={() => run(() => decideAction(roomId, a.id, a.decision === "approved" ? "declined" : "approved"))}>
                    {a.decision === "approved" ? "Shut them out again" : "Let them in after all"}
                  </button>
                </div>
              )}
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The room's Access section (rooms redesign §1): its steps in order, as flat rows, and, unless the builder shows them
 * under "Waiting on you", the asks waiting on a decision. Where each person stands is People's (one list of people).
 */
export function GatePanel({ roomId, manage, screen, waitingShown = false, items = [] }: { roomId: string; manage: boolean; screen: GateScreen; waitingShown?: boolean; items?: Array<{ title: string; gated: boolean; opensAfterStepId: string | null }> }) {
  // The items each step opens: those named on it, and on the last step those on every step.
  const live = new Set(screen.steps.map((s) => s.id));
  const opening = (stepId: string, last: boolean) => items.filter((i) => i.gated && (i.opensAfterStepId === stepId || (last && (!i.opensAfterStepId || !live.has(i.opensAfterStepId))))).map((i) => i.title);
  const ctx: Ctx = { docs: screen.docs, people: screen.people, invitees: screen.invitees, owner: screen.owner, dealLinked: screen.dealLinked, deal: screen.deal };
  return (
    <section id="access" className={`fx-card ${rooms.builderCard}`} aria-labelledby="access-title">
      <CardHeader
        title={<span id="access-title">Steps before they can open it</span>}
        count={screen.steps.length}
        actions={manage ? <AddStep roomId={roomId} kinds={screen.kinds} ctx={ctx} /> : undefined}
      />
      <div className={rooms.cardBody}>
        {screen.steps.length ? (
          <ol className={rooms.list} aria-label="Steps before they can open it">
            {screen.steps.map((s, n) => (
              <StepRow key={s.id} roomId={roomId} step={s} n={n} count={screen.steps.length} manage={manage} kinds={screen.kinds} ctx={ctx} opening={opening(s.id, n === screen.steps.length - 1)} next={screen.steps[n + 1]?.title ?? null} />
            ))}
          </ol>
        ) : (
          <div className={rooms.empty}>
            <EmptyState
              moment="empty"
              title="No steps yet"
              hint={manage ? "Locked pages stay locked for everyone until you add a step, such as an NDA." : "Locked pages stay locked for everyone."}
            />
          </div>
        )}
        {!waitingShown && screen.waiting.length > 0 && <Requests roomId={roomId} waiting={screen.waiting} manage={manage} />}
      </div>
    </section>
  );
}
