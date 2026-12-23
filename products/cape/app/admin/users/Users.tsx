"use client";
import { useState } from "react";
import AdminPage from "../AdminPage";
import { SETTINGS_PAGE_NAMES } from "@codefox/shared/access";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { CopyField } from "@/packages/brand/react/copy";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Table, THead, TBody, Tr, Th, Td, TableEmpty, IdentCell } from "@/packages/brand/react/Table";
import { RowActions } from "@/packages/brand/react/RowActions";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { EditorDialog, Field, Loading, request, toastFailure, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import { Readout } from "../Instruments";
import styles from "../Admin.module.css";
import { roleWord } from "@/lib/role-words";
import { PHONE } from "@/lib/place-names";
type Role = "admin" | "lead" | "agent";
type User = { id: string; email: string; name: string | null; role: Role; active: boolean; invitedAt: string | null; inviteExpiresAt?: string | null };
const ROLES: { role: Role; hint: string }[] = [
  { role: "agent", hint: "Takes and makes calls." },
  { role: "lead", hint: "Takes calls, and also watches the team live and helps on calls." },
  { role: "admin", hint: "Takes calls, and also changes these settings." },
];
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
function state(user: User): { tone: "success" | "quiet" | "warning"; words: string } {
  if (!user.active) return { tone: "quiet", words: "Switched off" };
  if (user.invitedAt) return user.inviteExpiresAt && Date.parse(user.inviteExpiresAt) <= Date.now()
    ? { tone: "warning", words: "Invite expired" } : { tone: "warning", words: "Invited" };
  return { tone: "success", words: "Active" };
}
function RoleSelect({ value, onChange, ...props }: { value: Role; onChange: (role: Role) => void; id: string }) {
  return <select {...props} className="fx-select" value={value} onChange={e => onChange(e.target.value as Role)}>
    {ROLES.map(r => <option key={r.role} value={r.role}>{roleWord(r.role)}: {r.hint}</option>)}</select>;
}

export default function Users() {
  const resource = useResource<{ users: User[] }>("/api/admin/users");
  const [inviteUrl, setInviteUrl] = useState<{ email: string; url: string } | null>(null);
  const [editing, setEditing] = useState<User | null>(null);
  const [inviting, setInviting] = useState(false);
  const users = resource.data?.users;
  const active = users?.filter(user => user.active && !user.invitedAt) ?? [];
  const count = (role: Role) => active.filter(user => user.role === role).length;
  const invited = users?.filter(user => user.active && user.invitedAt).length ?? 0;
  async function newLink(user: User) {
    try {
      const result = await request<{ user: User; inviteUrl: string }>(`/api/admin/users/${encodeURIComponent(user.id)}/invite`, "POST", {});
      resource.setData(current => current ? { users: current.users.map(item => item.id === user.id ? result.user : item) } : current);
      setInviteUrl({ email: user.email, url: result.inviteUrl });
      toast(`New invite link for ${user.email}`, { tone: "success" });
    } catch (failure) { toastFailure(`No new invite link for ${user.email}`, failure); }
  }
  const head = { title: SETTINGS_PAGE_NAMES.people, description: `Everyone who can sign in to ${PHONE}. Everyone active takes calls; team leads also watch the team, and managers also change these settings.`,
    scope: users && <Readout value={active.length} label={active.length === 1 ? "active person" : "active people"} detail={`${(["agent", "lead", "admin"] as const).map(role => `${count(role)} ${roleWord(role, count(role)).toLowerCase()}`).join(" · ")}${invited ? ` · ${invited} invited` : ""}`} /> };
  if (!users) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  const invite = () => setInviting(true);
  return <AdminPage {...head}>
    <SettingsSection title={`Who can use ${PHONE}`} description="Invite each person with a sign-up link. Switching someone off keeps their calls and history."
      actions={<button type="button" className="fx-btn fx-btn-sm fx-btn-primary" onClick={invite}>Invite someone</button>}>
      <Table embedded stack caption="People">
        <THead><Tr><Th>Person</Th><Th>Role</Th><Th>State</Th><Th><span className="fx-sr-only">Actions</span></Th></Tr></THead>
        <TBody>{!users.length ? <TableEmpty columns={4} bare headingLevel={3} title="Nobody here yet."
            hint="Invite your agents: each gets a link to choose a password."
            action={<button type="button" className="fx-btn fx-btn-sm" onClick={invite}>Invite someone</button>} />
          : users.map(user => { const s = state(user); return <Tr key={user.id}>
            <Td><IdentCell lead={<Avatar name={user.name || user.email} />} title={user.name || user.email} sub={user.name ? user.email : undefined} mono /></Td>
            <Td>{roleWord(user.role)}</Td>
            <Td><span className={styles.row}><Chip tone={s.tone}>{s.words}</Chip>{user.invitedAt && <span className={styles.muted}>Invited {day(user.invitedAt)}</span>}</span></Td>
            <Td align="end"><RowActions label={`Actions for ${user.email}`} actions={[
              { label: "Change role or switch off", run: () => setEditing(user) },
              { label: "New invite link", hidden: !(user.active && user.invitedAt), run: () => newLink(user) },
            ]} /></Td>
          </Tr>; })}</TBody>
      </Table>
    </SettingsSection>

    <EditorDialog open={inviting} onClose={() => setInviting(false)} title="Invite someone" description={`${PHONE} makes a sign-up link for this person. Nothing is emailed: you send them the link.`}
      submitLabel="Create invite link" savedLabel={null} initial={{ email: "", role: "agent" as Role }} save={async draft => {
        const result = await request<{ user: User; inviteUrl: string }>("/api/admin/users/invite", "POST", draft);
        resource.setData(current => current ? { users: [...current.users, result.user] } : current);
        setInviteUrl({ email: result.user.email, url: result.inviteUrl });
        toast(`Invite created for ${result.user.email}`, { tone: "success" });
        return draft;
      }}>{(draft, set) => <>
      <Field name="email" label="Email">{props => <input {...props} className="fx-input" type="email" required autoComplete="off" value={draft.email} onChange={e => set({ ...draft, email: e.target.value })} />}</Field>
      <Field name="role" label="Role">{props => <RoleSelect {...props} value={draft.role} onChange={role => set({ ...draft, role })} />}</Field>
    </>}</EditorDialog>
    <EditorDialog key={editing?.id ?? "none"} open={!!editing} onClose={() => setEditing(null)} title={editing ? `Change ${editing.name || editing.email}` : ""}
      description={editing?.name ? editing.email : undefined} savedLabel={editing ? `${editing.name || editing.email} saved.` : null}
      initial={{ role: editing?.role ?? "agent", active: editing?.active ?? true }} save={async draft => {
        const result = await request<{ user: User }>(`/api/admin/users/${encodeURIComponent(editing!.id)}`, "PATCH", draft);
        resource.setData(current => current ? { users: current.users.map(item => item.id === editing!.id ? result.user : item) } : current);
        return { role: result.user.role, active: result.user.active };
      }}>{(draft, set) => <>
      <Field name="role" label="Role">{props => <RoleSelect {...props} value={draft.role} onChange={role => set({ ...draft, role })} />}</Field>
      <Field name="active" label="Can sign in" hint="Switched off, they can’t sign in or take calls. Their calls and history are kept.">{props =>
        <select {...props} className="fx-select" value={String(draft.active)} onChange={e => set({ ...draft, active: e.target.value === "true" })}><option value="true">Yes, active</option><option value="false">No, switched off</option></select>}</Field>
    </>}</EditorDialog>
    <Dialog open={!!inviteUrl} onOpenChange={open => { if (!open) setInviteUrl(null); }}>
      <DialogContent closeLabel="Close">
        <DialogTitle>Send this link to {inviteUrl?.email}</DialogTitle>
        <DialogDescription>It works once, for 7 days, and is shown only now. If it is lost or runs out, choose New invite link on their row.</DialogDescription>
        {inviteUrl && <div className={styles.inviteUrl}><CopyField value={inviteUrl.url} label="Invite link" action="Copy link" buttonClassName="fx-btn fx-btn-primary" /></div>}
        <DialogFooter><button type="button" className="fx-btn" onClick={() => setInviteUrl(null)}>Done</button></DialogFooter>
      </DialogContent>
    </Dialog>
  </AdminPage>;
}
