"use client";
import { useState } from "react";
import AdminPage from "../AdminPage";
import { Person } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { CopyField } from "@/packages/brand/react/copy";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Alert } from "@/packages/brand/react/Notice";
import { EmptyState } from "../../components/States";
import { Editor, Field, Loading, request, toastFailure, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Readout } from "../Instruments";
import styles from "../Admin.module.css";
import { roleCount } from "@/lib/role-words";
type Role = "admin" | "lead" | "agent";
type User = { id: string; email: string; name: string | null; role: Role; active: boolean; invitedAt: string | null; inviteExpiresAt?: string | null };
const roleNames: Record<Role, string> = { agent: "Can use", lead: "Team lead", admin: "Can manage" };
function Roles() { return <><option value="agent">Can use</option><option value="lead">Team lead</option><option value="admin">Can manage</option></>; }
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
/**
 * What a person's account is now: deactivated, an invitation nobody has accepted (they can't sign in yet; past its
 * expiry the link no longer works), or in use. An invitee was shown "Active" and counted as one before.
 */
function state(user: User): { tone: "success" | "quiet" | "warning"; words: string } {
  if (!user.active) return { tone: "quiet", words: "Inactive" };
  if (user.invitedAt) return user.inviteExpiresAt && Date.parse(user.inviteExpiresAt) <= Date.now()
    ? { tone: "warning", words: `Invite expired ${day(user.inviteExpiresAt)}` } : { tone: "warning", words: "Invited, not signed in yet" };
  return { tone: "success", words: "Active" };
}
/**
 * `adminPeopleUrl` is set while Codefox Admin manages Cape's people (`PEOPLE_MANAGED_BY=admin`): the page is the roster
 * only, with no invite form, no role or active controls and no new links (their routes refuse too), and says where to
 * make the change.
 */
export default function Users({ adminPeopleUrl = null }: { adminPeopleUrl?: string | null }) {
  const resource = useResource<{ users: User[] }>("/api/admin/users");
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [reissuing, setReissuing] = useState<string | null>(null);
  const active = resource.data?.users.filter(user => user.active && !user.invitedAt) ?? [];
  async function newLink(user: User) {
    setReissuing(user.id); setInviteUrl(null);
    try {
      const result = await request<{ user: User; inviteUrl: string }>(`/api/admin/users/${encodeURIComponent(user.id)}/invite`, "POST", {});
      setInviteUrl(result.inviteUrl);
      resource.setData(current => current ? { users: current.users.map(item => item.id === user.id ? result.user : item) } : current);
      toast(`New invite link for ${user.email}`, { tone: "success", description: "Copy it from the box above." });
    } catch (failure) { toastFailure(`No new invite link for ${user.email}`, failure); }
    finally { setReissuing(null); }
  }
  const count = (role: Role) => active.filter(user => user.role === role).length;
  const invited = resource.data?.users.filter(user => user.active && user.invitedAt).length ?? 0;
  const head = { title: "People", description: "People who can use Cape take calls. Team leads also watch the live team. People who can manage Cape change these settings. Deactivating keeps a user’s history.",
    scope: resource.data && <Readout value={active.length} label="active users" detail={`${(["agent", "lead", "admin"] as const).map(role => roleCount(role, count(role))).join(" · ")}${invited ? ` · ${invited} invited` : ""}`} /> };
  if (!resource.data) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  // Who, then what their account is: the role a quiet fact, the state its tone (never the accent, canon §6).
  const heading = (user: User) => <Person size="md" name={user.name || user.email} detail={user.name ? <span className={styles.mono}>{user.email}</span> : undefined} />;
  const facts = (user: User) => <span className={styles.row}><Chip tone="quiet">{roleNames[user.role]}</Chip><Chip tone={state(user).tone}>{state(user).words}</Chip>{user.invitedAt && <span>Invited {day(user.invitedAt)}</span>}</span>;
  if (adminPeopleUrl) return <AdminPage {...head}>
    <Alert tone="info" live="off">People, their roles and their access are managed in Codefox Admin. <a href={adminPeopleUrl}>Open People in Codefox Admin</a> to invite someone, change a role or remove access.</Alert>
    <div className={styles.stack}><SectionHead title="People" count={resource.data.users.length} />
    {resource.data.users.length === 0 && <EmptyState headingLevel={3} title="No users returned." />}
    {resource.data.users.map(user => <SettingsSection key={user.id} aria-label={user.email} title={heading(user)} description={facts(user)} />)}</div>
  </AdminPage>;
  return <AdminPage {...head}>
    <Editor title="Invite user" submitLabel="Create invite" savedLabel="Invite created." description="Creates a one-time sign-up link for this person. Nothing is emailed: you share the link." initial={{ email: "", role: "agent" as Role }} save={async draft => {
      setInviteUrl(null);
      const result = await request<{ user: User; inviteUrl: string }>("/api/admin/users/invite", "POST", draft);
      setInviteUrl(result.inviteUrl);
      resource.setData(current => current ? { users: [...current.users, result.user] } : current);
      return { email: "", role: "agent" as const };
    }}>{(draft, set) => <div className={styles.inviteGrid}>
      <Field name="email" label="Invite email">{props => <input {...props} className="fx-input" type="email" required autoComplete="off" value={draft.email} onChange={e => set({ ...draft, email: e.target.value })} />}</Field>
      <Field name="role" label="Invite role">{props => <select {...props} className="fx-select" value={draft.role} onChange={e => set({ ...draft, role: e.target.value as Role })}><Roles /></select>}</Field>
    </div>}</Editor>
    {inviteUrl && <Alert tone="success" aria-label="New invite" title={<h2 className={styles.alertTitle}>Copy this invite now</h2>}>
      <p>This link is shown once and works for 7 days. It disappears when you dismiss it, leave this page or reload. If it is lost or runs out, press New invite link on their row.</p>
      <div className={styles.inviteUrl}><CopyField value={inviteUrl} label="Invite URL" action="Copy invite URL" buttonClassName="fx-btn fx-btn-primary" />
        <button className="fx-btn" onClick={() => setInviteUrl(null)}>Dismiss invite URL</button></div>
    </Alert>}
    <div className={styles.stack}><SectionHead title="People" count={resource.data.users.length} />
    {resource.data.users.length === 0 && <EmptyState headingLevel={3} title="No users returned." />}
    {resource.data.users.map(user => <Editor key={user.id} title={user.email} submitName={`Save ${user.email}`}
      heading={heading(user)} description={facts(user)}
      extraActions={user.active && user.invitedAt ? <>
        <button type="button" className="fx-btn" disabled={reissuing === user.id} onClick={() => void newLink(user)} aria-label={`New invite link for ${user.email}`}>New invite link</button></> : undefined}
      initial={{ role: user.role, active: user.active }} save={async draft => {
      const result = await request<{ user: User }>(`/api/admin/users/${encodeURIComponent(user.id)}`, "PATCH", draft);
      resource.setData(current => current ? { users: current.users.map(item => item.id === user.id ? result.user : item) } : current);
      return { role: result.user.role, active: result.user.active };
    }}>{(draft, set) => <div className={styles.pair}>
      <Field name="role" label="Role" hiddenSuffix={`for ${user.email}`}>{props => <select {...props} className="fx-select" value={draft.role} onChange={e => set({ ...draft, role: e.target.value as Role })}><Roles /></select>}</Field>
      <Field name="active" label="Active state" hiddenSuffix={`for ${user.email}`}>{props => <select {...props} className="fx-select" value={String(draft.active)} onChange={e => set({ ...draft, active: e.target.value === "true" })}><option value="true">Active</option><option value="false">Inactive (deactivated)</option></select>}</Field>
    </div>}</Editor>)}</div>
  </AdminPage>;
}
