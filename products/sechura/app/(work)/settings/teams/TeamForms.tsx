"use client";

import type { ReactNode, RefObject } from "react";
import { ActionForm, SubmitButton, type ActionMessage } from "@/packages/brand/react/ActionForm";
import { guardSubmit, useConfirm } from "@/packages/brand/react/Dialog";
import { FormSelect } from "@/components/ui/Select";
import { usePeopleInAdmin } from "@/components/shell/WorkspaceContext";
import { notListed } from "@/lib/people/copy";
import { attempting } from "@/lib/ui/attempt";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import {
  addMemberAction, archiveTeamAction, createTeamAction, removeMemberAction, restoreTeamAction, type TeamState,
} from "./actions";

/** Focused when it is a refusal, which is ActionForm's contract. */
function Message(m: ActionMessage): ReactNode {
  return (
    <Alert ref={m.ref as RefObject<HTMLDivElement>} tone={m.tone === "error" ? "danger" : "success"} live={m.tone === "error" ? "assertive" : "polite"}>{m.text}</Alert>
  );
}

function Form({ action, children, inline = false }: { action: (s: TeamState, f: FormData) => Promise<TeamState>; children: ReactNode; inline?: boolean }) {
  return <ActionForm<TeamState> action={attempting(action)} className={inline ? "sx-team-act" : "wl-form sx-team-form"} renderMessage={Message} messageAt="end">{children}</ActionForm>;
}

export function CreateTeamForm() {
  return (
    <Form action={createTeamAction}>
      <Field label="Name"><Input id="team-name" name="name" required maxLength={200} autoComplete="off" placeholder="Dispatch, Finance, Field engineers…" /></Field>
      <Field label="Key" optional><Input className="sx-mono" id="team-key" name="key" maxLength={63} pattern="[a-z][a-z0-9_]{0,62}" autoComplete="off" placeholder="made from the name" /></Field>
      <p className="wl-muted">Automations, approval steps and templates name a team by its key, so it never changes and is never reused.</p>
      <SubmitButton className="fx-btn fx-btn-primary" pendingLabel="Creating…">Create team</SubmitButton>
    </Form>
  );
}

export function AddMemberForm({ id, people }: { id: string; people: Array<{ id: string; name: string; detail: string }> }) {
  const hint = <p className="wl-muted">{notListed(usePeopleInAdmin())}</p>;
  if (!people.length) return <><p className="wl-muted">Everyone who can be in a team is in this one.</p>{hint}</>;
  return (
    <Form action={addMemberAction}>
      <input type="hidden" name="id" value={id} />
      <div className="sx-team-add">
        <FormSelect name="principal" label="Person to add" placeholder="Choose a person" options={people.map((p) => ({ id: p.id, label: p.name, person: true, hint: p.detail }))} />
        <SubmitButton className="fx-btn fx-btn-sm fx-btn-primary" pendingLabel="Adding…">Add to team</SubmitButton>
      </div>
      {hint}
    </Form>
  );
}

export function RemoveMemberButton({ id, principal, name }: { id: string; principal: string; name: string }) {
  return (
    <Form action={removeMemberAction} inline>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="principal" value={principal} />
      <button type="submit" className="fx-btn fx-btn-ghost fx-btn-sm" aria-label={`Remove ${name} from the team`}>Remove</button>
    </Form>
  );
}

/**
 * When automations route work to the team, the question names them and the answer sends `acknowledge`, which
 * the command needs.
 */
export function ArchiveTeamButton({ id, name, uses, unseen = 0 }: { id: string; name: string; uses: string[]; unseen?: number }) {
  const confirm = useConfirm();
  // `unseen`: automations acting only on boards this admin can't read, counted and never named.
  const count = uses.length + unseen;
  const named = [...uses, ...(unseen ? [`${unseen} on ${unseen === 1 ? "a board" : "boards"} you can't see`] : [])];
  const warning = count
    ? `${count === 1 ? "An automation routes" : `${count} automations route`} work or notices to ${name}: ${named.join(", ")}. Archived, it gets none, and a run that names it by key fails. You can restore it.`
    : `Its members stop counting as in ${name}. You can restore it.`;
  return (
    <Form action={archiveTeamAction} inline>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="acknowledge" value={count ? "yes" : "no"} />
      <button type="submit" className="fx-btn fx-btn-sm" aria-label={`Archive ${name}`}
        onClick={guardSubmit(confirm, { title: `Archive ${name}?`, message: warning, confirmLabel: count ? "Archive anyway" : "Archive" })}>
        Archive team
      </button>
    </Form>
  );
}

export function RestoreTeamButton({ id, name }: { id: string; name: string }) {
  return (
    <Form action={restoreTeamAction} inline>
      <input type="hidden" name="id" value={id} />
      <button type="submit" className="fx-btn fx-btn-sm fx-btn-primary" aria-label={`Restore ${name}`}>Restore team</button>
    </Form>
  );
}
