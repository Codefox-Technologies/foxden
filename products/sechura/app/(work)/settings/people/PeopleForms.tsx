"use client";

import Link from "next/link";
import { useState, type ReactNode, type RefObject } from "react";
import { MEMBERSHIP_COPY, ROLE_COPY } from "@codefox/shared/access/copy.ts";
import { ActionForm, SubmitButton, type ActionMessage } from "@/packages/brand/react/ActionForm";
import { guardSubmit, useConfirm } from "@/packages/brand/react/Dialog";
import { REAUTH_TEXT } from "@/lib/people/copy";
import { activeAction, inviteAction, roleAction, type PeopleState } from "./actions";
import { attempting } from "@/lib/ui/attempt";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Select } from "@/packages/brand/react/controls";
import { Alert } from "@/packages/brand/react/Notice";

function Message(m: ActionMessage): ReactNode {
  return (
    <Alert ref={m.ref as RefObject<HTMLDivElement>} tone={m.tone === "error" ? "danger" : "success"} live={m.tone === "error" ? "assertive" : "polite"}>
      {m.text}{m.text === REAUTH_TEXT && <> <Link href="/reauth" target="_blank">Confirm it&apos;s you</Link></>}
    </Alert>
  );
}

function Form({ action, children, inline = false, onSuccess }: { action: (s: PeopleState, f: FormData) => Promise<PeopleState>; children: ReactNode; inline?: boolean; onSuccess?: () => void }) {
  return (
    <ActionForm<PeopleState> action={attempting(action)} onSuccess={onSuccess} className={inline ? "wl-people-act" : "wl-form"} renderMessage={Message} messageAt="end">
      {children}
    </ActionForm>
  );
}

export function InviteForm() {
  const [guest, setGuest] = useState(false);
  return (
    <Form action={inviteAction} onSuccess={() => setGuest(false)}>
      <Field label={MEMBERSHIP_COPY.inviteEmailLabel}><Input id="people-email" name="email" type="email" required autoComplete="off" /></Field>
      <Field label="Name"><Input id="people-name" name="name" maxLength={200} placeholder="Shown on records and in mentions" /></Field>
      <Field label="Kind">
<Select id="people-kind" name="kind" value={guest ? "guest" : "member"} onChange={(e) => setGuest(e.target.value === "guest")}>
          <option value="member">Member: part of the organisation</option>
          <option value="guest">Guest: only the boards they are named on</option>
        </Select>
</Field>
      {!guest && <Field label={MEMBERSHIP_COPY.inviteRoleLabel}>
<Select id="people-role" name="role" defaultValue="member">
          <option value="member">{ROLE_COPY.member.label}: {ROLE_COPY.member.blurb}</option>
          <option value="admin">{ROLE_COPY.admin.label}: {ROLE_COPY.admin.blurb}</option>
        </Select>
</Field>}
      <p className="wl-muted">Nothing is emailed: they sign in with this address through any of the workspace&apos;s sign-in doors.</p>
      <SubmitButton className="fx-btn fx-btn-primary" pendingLabel="Adding…">Add person</SubmitButton>
    </Form>
  );
}

export function RoleButton({ id, name, role }: { id: string; name: string; role: "admin" | "member" }) {
  const next = role === "admin" ? "member" : "admin";
  const word = next === "admin" ? MEMBERSHIP_COPY.promote : MEMBERSHIP_COPY.demote;
  return (
    <Form action={roleAction} inline>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="role" value={next} />
      <button type="submit" className="fx-btn fx-btn-ghost fx-btn-sm" aria-label={`${word}: ${name}`}>{word}</button>
    </Form>
  );
}

export function ActiveButton({ id, name, active, note }: { id: string; name: string; active: boolean; note?: string }) {
  const confirm = useConfirm();
  const word = active ? MEMBERSHIP_COPY.deactivate : MEMBERSHIP_COPY.reactivate;
  return (
    <Form action={activeAction} inline>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="active" value={active ? "false" : "true"} />
      <button type="submit" className={active ? "fx-btn fx-btn-ghost fx-btn-sm" : "fx-btn fx-btn-sm"} aria-label={`${word}: ${name}`}
        onClick={active ? guardSubmit(confirm, { title: `Deactivate ${name}?`, message: [MEMBERSHIP_COPY.deactivateConfirm, note].filter(Boolean).join(" "), confirmLabel: word }) : undefined}>
        {word}
      </button>
    </Form>
  );
}
