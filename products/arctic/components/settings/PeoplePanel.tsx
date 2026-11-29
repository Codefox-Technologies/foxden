"use client";
import { useCallback, useEffect, useState } from "react";
import {
  isRowLocked,
  MEMBERSHIP_COPY,
  ROLES,
  ROLE_COPY,
  STATUS_COPY,
  type Member,
  type MemberStatus,
  type Role,
} from "@codefox/shared/access";
import { Avatar } from "@brand/react/Avatar";
import { Button, Chip, Field, Input, Select } from "@brand/react/controls";
import { useConfirm } from "@brand/react/Dialog";
import { SkeletonText } from "@brand/react/Skeleton";
import { SettingsGroup, SettingsRow, CopyRow } from "@brand/react/Frame";
import { withBasePath } from "@codefox/shared/http/base-path";
import { toastError } from "@brand/react/Toaster";
import { formatDate } from "@codefox/shared/format";

/**
 * Who can sign in, and what they can do.
 *
 * **Arctic had none of this.** Roles came from `ADMIN_EMAILS` in the
 * environment, so "make Sam an admin" meant editing a compose file and
 * restarting; "Sam has left" meant nothing at all, because their Google account
 * kept working until somebody remembered to remove them from Workspace. Fennec
 * and Corsac both had a Users page — this product was the gap in the suite.
 *
 * Every visible string comes from `MEMBERSHIP_COPY` / `ROLE_COPY` /
 * `STATUS_COPY`. The markup is the suite's shared controls around Arctic's
 * own `Row`, the one piece of the settings layout nothing else draws.
 */

interface PendingInvite {
  id: string;
  email: string;
  role: Role;
  expiresAt: string;
}

interface Payload {
  members: Member[];
  invites: PendingInvite[];
  viewerId: string;
  /** Set when who is in is decided elsewhere — `lib/directory.ts`. */
  externalDirectory: { adminUrl: string } | null;
  /** Set while Codefox Admin manages people (`PEOPLE_MANAGED_BY=admin`): a read-only roster. */
  peopleFromAdmin?: { adminUrl: string | null } | null;
  /** The built-in password door is on: reset links, and invitees set a password. */
  passwordSignIn?: boolean;
  /** The sign-in button an invitee will press, as the sign-in screen labels it. */
  signInWith?: string;
  /** True under `ARCTIC_ADMISSION=members`: an invitation is the only way in. */
  inviteOnly?: boolean;
}

const STATUS_TONE: Record<MemberStatus, "success" | "warning" | "danger"> = {
  active: "success",
  invited: "warning",
  deactivated: "danger",
};

export function PeoplePanel() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [resetLink, setResetLink] = useState<{ who: string; url: string } | null>(null);
  const confirm = useConfirm();

  /** A one-time reset link, shown once under the list for the admin to send. */
  async function makeResetLink(m: Member) {
    const who = m.name || m.email;
    const ok = await confirm({
      title: `Create a password reset link for ${who}?`,
      message: "Anyone holding the link can set this account's password, once, within 24 hours. An earlier link stops working.",
      confirmLabel: "Create link",
      tone: "primary",
    });
    if (!ok) return;
    setBusyId(m.id);
    setError(null);
    const res = await fetch(`/api/settings/members/${m.id}/reset-link`, { method: "POST" }).catch(() => null);
    const body = (await res?.json().catch(() => ({}))) ?? {};
    if (!res?.ok) {
      const why = body.error ?? (res ? "Could not create the reset link" : "Could not reach the server.");
      setError(why);
      toastError("Could not create the reset link", why);
    } else setResetLink({ who, url: body.url });
    setBusyId(null);
  }

  const load = useCallback(async () => {
    const res = await fetch("/api/settings/members");
    if (!res.ok) {
      setError((await res.json().catch(() => ({}))).error ?? "Could not load people");
      setData({ members: [], invites: [], viewerId: "", externalDirectory: null });
      return;
    }
    setError(null);
    setData(await res.json());
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function patch(id: string, body: Record<string, unknown>) {
    setBusyId(id);
    setError(null);
    const res = await fetch(`/api/settings/members/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    if (!res?.ok) {
      const why = (await res?.json().catch(() => ({})))?.error ?? (res ? "That did not work" : "Could not reach the server.");
      setError(why);
      toastError("That change did not go through", why);
    }
    await load();
    setBusyId(null);
  }

  if (!data) {
    return (
      <SettingsGroup title={MEMBERSHIP_COPY.peopleTitle} description={MEMBERSHIP_COPY.peopleBlurb} className="mb-8 last:mb-0">
        <div className="px-4 py-3">
          <SkeletonText lines={3} />
        </div>
      </SettingsGroup>
    );
  }

  return (
    <>
      {error && (
        <p className="mb-4 rounded-md bg-danger/10 px-3 py-2 text-xs text-danger" role="alert">
          {error}
        </p>
      )}

      <SettingsGroup
        title={MEMBERSHIP_COPY.membersTitle}
        className="mb-8 last:mb-0"
        description={
          data.peopleFromAdmin ? (
            /* Codefox Admin is the master (lib/people-from-admin.ts): who is
               in, their role and their status are set there, and every door
               here refuses, so none is drawn. */
            <>
              People, their roles and their access are managed in{" "}
              {data.peopleFromAdmin.adminUrl ? (
                <a
                  href={data.peopleFromAdmin.adminUrl}
                  className="text-primary underline-offset-2 hover:underline"
                  target="_blank"
                  rel="noreferrer"
                >
                  Codefox Admin
                </a>
              ) : (
                "Codefox Admin"
              )}
              . This list is everyone with an account here; make changes there.
            </>
          ) : data.externalDirectory ? (
            /* External-directory mode: who is in is decided at the link, and
               this list is the record of who has signed in. The admin toggle
               stays — Arctic admin is about this product (connect the bot,
               edit the workspace), not about the platform. */
            <>
              Who can sign in is managed in{" "}
              <a
                href={data.externalDirectory.adminUrl}
                className="text-primary underline-offset-2 hover:underline"
                target="_blank"
                rel="noreferrer"
              >
                the organization&apos;s directory
              </a>
              , not here. This list is everyone who has signed in; who can manage this
              workspace is still set here.
            </>
          ) : (
            MEMBERSHIP_COPY.peopleBlurb
          )
        }
      >
          {data.members.map((m) => {
            /* The last-admin reason belongs to the ROW, stated once. Corsac
               learned this by rendering it on two controls in one cell, which
               printed the sentence twice run together with no separator. */
            const locked = isRowLocked(data.members, m.id);
            const nextRole: Role = m.role === "admin" ? "member" : "admin";
            return (
              <SettingsRow
                key={m.id}
                dense
                icon={<Avatar name={m.name || m.email} size="md" />}
                label={
                  <>
                    {m.name || m.email}
                    {m.id === data.viewerId && (
                      <span className="ml-2 text-xs font-normal text-muted">
                        {MEMBERSHIP_COPY.selfNote}
                      </span>
                    )}
                  </>
                }
                hint={
                  <>
                    {m.email}
                    <span className="block text-muted">{ROLE_COPY[m.role].blurb}</span>
                    {locked && (
                      <>
                        {" "}
                        <span className="text-warning">{MEMBERSHIP_COPY.lastAdmin}</span>
                      </>
                    )}
                  </>
                }
              >
                <Chip tone="neutral">{ROLE_COPY[m.role].label}</Chip>
                {m.status !== "active" && (
                  <Chip tone={STATUS_TONE[m.status]}>{STATUS_COPY[m.status].chip}</Chip>
                )}
                {!data.peopleFromAdmin && (
                  <Button
                    size="sm"
                    disabled={locked || busyId === m.id}
                    onClick={() => patch(m.id, { role: nextRole })}
                  >
                    {ROLE_COPY[nextRole].label}
                  </Button>
                )}
                {!data.externalDirectory && !data.peopleFromAdmin && (
                  <Button
                    size="sm"
                    variant={m.status === "deactivated" ? "secondary" : "ghost"}
                    disabled={locked || busyId === m.id}
                    title={m.status === "deactivated" ? undefined : MEMBERSHIP_COPY.deactivateConfirm}
                    onClick={() => patch(m.id, { active: m.status === "deactivated" })}
                  >
                    {m.status === "deactivated"
                      ? MEMBERSHIP_COPY.reactivate
                      : MEMBERSHIP_COPY.deactivate}
                  </Button>
                )}
                {data.passwordSignIn && !data.peopleFromAdmin && m.status !== "deactivated" && (
                  <Button size="sm" variant="ghost" disabled={busyId === m.id} onClick={() => makeResetLink(m)}>
                    Reset link
                  </Button>
                )}
              </SettingsRow>
            );
          })}
          {resetLink && (
            <CopyRow
              label={`Password reset link for ${resetLink.who}. Works once, for 24 hours; send it to them yourself.`}
              value={resetLink.url}
            />
          )}
      </SettingsGroup>

      {!data.externalDirectory && !data.peopleFromAdmin && (
        <InvitePanel
          invites={data.invites}
          onChange={load}
          signInWith={data.signInWith ?? "single sign-on"}
          passwordSignIn={Boolean(data.passwordSignIn)}
          inviteOnly={data.inviteOnly ?? false}
        />
      )}
    </>
  );
}

function InvitePanel({
  invites,
  onChange,
  passwordSignIn,
  signInWith,
  inviteOnly,
}: {
  invites: PendingInvite[];
  onChange: () => void;
  passwordSignIn: boolean;
  signInWith: string;
  inviteOnly: boolean;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const confirm = useConfirm();

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/api/settings/members", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, role }),
    }).catch(() => null);
    const body = (await res?.json().catch(() => ({}))) ?? {};
    if (!res?.ok) {
      const why = body.error ?? (res ? "Could not create the invitation" : "Could not reach the server.");
      setError(why);
      toastError("Could not create the invitation", why);
    } else {
      setEmail("");
      setLink(`${window.location.origin}${withBasePath(`/signin?invite=${body.token}`)}`);
      onChange();
    }
    setBusy(false);
  }

  return (
    <SettingsGroup
      title={MEMBERSHIP_COPY.inviteTitle}
      className="mb-8 last:mb-0"
      /* Arctic has no account mail of its own — lib/email.ts sends meeting
         notices, not invitations — so the admin gets the link and sends it
         however they already talk to the person. Saying so beats implying an
         email went out that never will. */
      description={`${
        passwordSignIn
          ? "No invitation is sent for you. Copy the link and send it however you like. It lets them choose a password, and the role is already decided."
          : `No invitation is sent for you. Copy the link and send it however you like. The role is already decided, and applies the first time they sign in with ${signInWith} using this address.`
      }${inviteOnly ? " Only people you invite can sign in." : ""}`}
    >
      <div className="px-4 py-3">
        <form onSubmit={send} className="flex flex-wrap items-end gap-2">
          <Field className="min-w-[16rem] flex-1" label={MEMBERSHIP_COPY.inviteEmailLabel}>
            <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label={MEMBERSHIP_COPY.inviteRoleLabel}>
            <Select value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_COPY[r].label}
                </option>
              ))}
            </Select>
          </Field>
          <Button type="submit" variant="primary" size="sm" loading={busy}>
            {MEMBERSHIP_COPY.inviteSubmit}
          </Button>
        </form>
        {error && (
          <p className="mt-2 text-xs text-danger" role="alert">
            {error}
          </p>
        )}
      </div>
      {link && <CopyRow label={MEMBERSHIP_COPY.inviteSent} value={link} />}

      {invites.length === 0 ? (
        <SettingsRow label={MEMBERSHIP_COPY.invitesTitle} hint={MEMBERSHIP_COPY.invitesEmpty} />
      ) : (
        invites.map((i) => (
          <SettingsRow
            key={i.id}
            dense
            icon={<Avatar name={i.email} size="md" />}
            label={i.email}
            hint={`${ROLE_COPY[i.role].label} · expires ${formatDate(i.expiresAt)}`}
          >
            <Chip tone="warning">{STATUS_COPY.invited.chip}</Chip>
            <Button
              size="sm"
              variant="ghost"
              loading={revoking === i.id}
              loadingLabel="Revoking…"
              onClick={async () => {
                // Confirm — revoking a live invite silently invalidates the
                // link the invitee is holding, and the row disappears with
                // no undo. Every sibling admin action goes through a confirm.
                if (!(await confirm({ title: `Revoke the invitation to ${i.email}?`, confirmLabel: "Revoke" }))) return;
                setRevoking(i.id);
                try {
                  await fetch(`/api/settings/invites/${i.id}`, { method: "DELETE" });
                  onChange();
                } finally {
                  setRevoking(null);
                }
              }}
            >
              {MEMBERSHIP_COPY.inviteRevoke}
            </Button>
          </SettingsRow>
        ))
      )}
    </SettingsGroup>
  );
}
