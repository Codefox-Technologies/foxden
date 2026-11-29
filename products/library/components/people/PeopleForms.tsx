"use client";

import { useEffect, useState, useTransition } from "react";
import { MEMBERSHIP_COPY, ROLE_COPY, ROLES, type Role } from "@codefox/shared/access";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, Field, Input, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { PlusIcon } from "@/components/icons";
import { CopyField } from "@/packages/brand/react/copy";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import {
  addAgentAction,
  addPersonAction,
  changePasswordAction,
  passwordLinkAction,
  renameSelfAction,
  setActiveAction,
  setRoleAction,
  type AgentState,
  type LinkState,
} from "@/app/(app)/actions";

/** Settings forms: your own account, and (for an admin) the organisation's people. Words from `@codefox/shared/access`. */

export function NameForm({ name }: { name: string }) {
  return (
    <ActionForm action={renameSelfAction} className="lib-inline-form" onError={(s) => toastError("Your name was not saved", new Error(s.error))}>
      <Field label="Your name">
        <Input name="name" defaultValue={name} required maxLength={120} autoComplete="name" />
      </Field>
      <button type="submit" className="fx-btn">Save</button>
    </ActionForm>
  );
}

export function PasswordForm({ hasPassword }: { hasPassword: boolean }) {
  return (
    <ActionForm action={changePasswordAction} className="lib-stack" onError={(s) => toastError("Your password was not changed", new Error(s.error))}>
      {hasPassword && (
        <Field label="Current password">
          <Input name="current" type="password" autoComplete="current-password" required />
        </Field>
      )}
      <Field label="New password" hint="At least 12 characters.">
        <Input name="next" type="password" autoComplete="new-password" minLength={12} required />
      </Field>
      <div><button type="submit" className="fx-btn">{hasPassword ? "Change password" : "Set a password"}</button></div>
    </ActionForm>
  );
}

/** A person's role, saved as it is changed (the server keeps the last-admin rule; a refusal puts the old role back). */
export function RoleForm({ userId, name, role }: { userId: string; name: string; role: Role }) {
  const [value, setValue] = useState<Role>(role);
  const [pending, start] = useTransition();
  useEffect(() => setValue(role), [role]);
  const choose = (next: Role) => {
    if (next === value) return;
    setValue(next);
    start(async () => {
      const form = new FormData();
      form.set("userId", userId);
      form.set("role", next);
      try {
        const result = await setRoleAction({}, form);
        if (result.error) throw new Error(result.error);
        toast(`${name}'s level is now ${ROLE_COPY[next].label}.`);
      } catch (error) {
        setValue(role);
        toastError(`${name}'s level was not changed`, error);
      }
    });
  };
  return (
    <Select name="role" value={value} onChange={(e) => choose(e.currentTarget.value as Role)} aria-label={`${name}'s level`} aria-busy={pending || undefined} search={false}>
      {ROLES.map((r) => <option key={r} value={r}>{ROLE_COPY[r].label}</option>)}
    </Select>
  );
}

/**
 * A person's rarer actions behind one row menu (den canon v9, 7.5): a set-your-password link while they are active,
 * then, after a rule, switching them off (asked first) or back on. A link made shows under the row, to copy. Never
 * drawn while Foxden Admin manages people (PEOPLE_MANAGED_BY=admin): all of it is Admin's then, and each action refuses.
 * On your own row (`self`) the confirm speaks to you, there is no link for yourself (your password is on Account), and
 * once you are switched off the browser goes to sign-in, which says why.
 */
export function PersonActions({ userId, name, active, agent = false, self = false }: { userId: string; name: string; active: boolean; agent?: boolean; self?: boolean }) {
  const [link, setLink] = useState<LinkState>({});
  const form = (more: Record<string, string> = {}) => {
    const f = new FormData();
    f.set("userId", userId);
    for (const [k, v] of Object.entries(more)) f.set(k, v);
    return f;
  };
  const switchActive = async (on: boolean) => {
    const result = await setActiveAction({}, form({ active: String(on) }));
    if (!result.error && result.self) window.location.assign("/login?error=account_disabled");
    else if (!result.error && result.notice) toast(result.notice);
    return result;
  };
  const confirmOff = self
    ? { title: `${MEMBERSHIP_COPY.deactivate} yourself?`, message: "You will be signed out at once, here and everywhere else, and cannot sign back in until another manager reactivates you. Nothing you created is deleted.", confirmLabel: MEMBERSHIP_COPY.deactivate }
    : { title: `${MEMBERSHIP_COPY.deactivate} ${name}?`, message: MEMBERSHIP_COPY.deactivateConfirm, confirmLabel: MEMBERSHIP_COPY.deactivate };
  return (
    <>
      <RowActions
        label={`Actions for ${name}`}
        actions={[
          {
            label: "Make a set-your-password link",
            // An agent never signs in: switching it off is what stops its key. Your own password is changed on Account.
            hidden: !active || agent || self,
            run: async () => {
              const result = await passwordLinkAction({}, form());
              setLink(result);
              return result;
            },
          },
          active
            ? { label: MEMBERSHIP_COPY.deactivate, tone: "danger", confirm: confirmOff, run: () => switchActive(false) }
            : { label: MEMBERSHIP_COPY.reactivate, run: () => switchActive(true) },
        ]}
      />
      {link.link && (
        <div className="lib-person-link">
          <LinkResult state={link} />
        </div>
      )}
    </>
  );
}

function LinkResult({ state }: { state: LinkState }) {
  if (state.error) return <p role="alert" className="fx-error">{state.error}</p>;
  if (!state.link) return null;
  return (
    <div className="lib-stack" role="status">
      <p className="fx-hint">{state.notice}</p>
      <CopyField value={state.link} label="Set-your-password link" action="Copy link" />
    </div>
  );
}

/**
 * Adding a person, in its dialog (`AddPeople`). Once they are added the form gives way to what to do next: their
 * set-your-password link to copy, then Done, or another person.
 */
export function AddPersonForm({ onDone }: { onDone: () => void }) {
  const [made, setMade] = useState<LinkState>({});
  if (made.link) {
    return (
      <div className="lib-stack">
        <LinkResult state={made} />
        <DialogFooter>
          <Button onClick={() => setMade({})}>Add another</Button>
          {/* Done puts the link away too, so the dialog opens on an empty form next time. */}
          <Button variant="primary" autoFocus onClick={() => (setMade({}), onDone())}>Done</Button>
        </DialogFooter>
      </div>
    );
  }
  return (
    <ActionForm<LinkState>
      action={addPersonAction}
      className="lib-stack"
      messageAt="end"
      // The made link and its words take the form's place (above); the form's own line is only for a refusal, said once,
      // in the dialog beside the fields, not again in a toast behind it.
      renderMessage={(m) => (m.tone === "error" ? <p ref={m.ref as React.RefObject<HTMLParagraphElement>} role="alert" tabIndex={-1} className="fx-error">{m.text}</p> : null)}
      onSubmit={() => setMade({})}
      onSuccess={setMade}
    >
      <Field label={MEMBERSHIP_COPY.inviteEmailLabel}>
        <Input name="email" type="email" required autoComplete="off" />
      </Field>
      <Field label="Name" hint="Optional. They can change it once they are in.">
        <Input name="name" autoComplete="off" />
      </Field>
      <Field label={MEMBERSHIP_COPY.inviteRoleLabel}>
        <Select name="role" defaultValue="member" search={false}>
          {ROLES.map((r) => <option key={r} value={r}>{ROLE_COPY[r].label}</option>)}
        </Select>
      </Field>
      <div><SubmitButton className="fx-btn fx-btn-primary" pendingLabel="Add person">Add person</SubmitButton></div>
    </ActionForm>
  );
}

/** An agent identity of the organisation's own (lib/people/agents.ts): its name. */
export function AddAgentForm() {
  return (
    <ActionForm<AgentState>
      action={addAgentAction}
      className="lib-stack"
      messageAt="end"
      errorClassName="fx-error"
      noticeClassName="fx-hint"
      onError={(s) => toastError("The agent was not added", new Error(s.error))}
    >
      <Field label="Agent's name" hint="What its pages and edits are signed with, such as Wiki keeper. You own it, and manage its personal space beside it.">
        <Input name="name" required maxLength={80} autoComplete="off" />
      </Field>
      <div><SubmitButton className="fx-btn fx-btn-secondary" pendingLabel="Add agent">Add agent</SubmitButton></div>
    </ActionForm>
  );
}

/**
 * Adding to the roster, asked for only when wanted (Settings, Organisation): two buttons in the list's band, each
 * opening its form in a dialog. A person's dialog stays open on the set-your-password link it made, to copy; the list
 * behind it has them already.
 */
export function AddPeople() {
  const [open, setOpen] = useState<"person" | "agent" | null>(null);
  return (
    <>
      <Button variant="primary" size="sm" leading={<PlusIcon />} onClick={() => setOpen("person")}>Add person</Button>
      <Button size="sm" onClick={() => setOpen("agent")}>Add agent</Button>
      <Dialog open={open === "person"} onOpenChange={(next) => setOpen(next ? "person" : null)}>
        <DialogContent closeLabel="Close">
          <DialogTitle>Add a person</DialogTitle>
          <DialogDescription>They get a link to set their own password. Nothing is emailed: copy the link and send it to them.</DialogDescription>
          <AddPersonForm onDone={() => setOpen(null)} />
        </DialogContent>
      </Dialog>
      <Dialog open={open === "agent"} onOpenChange={(next) => setOpen(next ? "agent" : null)}>
        <DialogContent closeLabel="Close">
          <DialogTitle>Add an agent</DialogTitle>
          {/* What an agent does here on its own, and how it does more (owner's call: the button stays). */}
          <DialogDescription>
            An agent is an AI with a name of its own. What it writes is signed with that name and marked as AI. Here it is chosen on{" "}
            <a className="fx-link" href="/settings/brain">Brain</a>, as who the brain&apos;s work acts as and for the daily report. To work in pages itself, it
            connects through Foxden Admin.
          </DialogDescription>
          <AddAgentForm />
        </DialogContent>
      </Dialog>
    </>
  );
}
