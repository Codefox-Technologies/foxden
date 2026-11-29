"use client";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api, ApiError, errorMessage, write } from "@/lib/client/api";
import type { StaffWorkspace } from "@/lib/client/types";
import { ErrorNotice } from "../ErrorNotice";
import { Button, Card, Chip, FieldError, Select, type ChipTone } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Input } from "@/packages/brand/react/inputs";
import { EmptyState } from "@/packages/brand/react/feedback";
import { FilterPicker } from "@/packages/brand/react/Filter";
import { RowActions } from "@/packages/brand/react/RowActions";
import { SettingsScreen } from "./SettingsScreen";
import { INBOXES_TAB } from "./SettingsTabs";
import { strandedNotice } from "./staff-roles";
import "./settings.css";
import { Loading, SkeletonCard } from "@/packages/brand/react/Skeleton";
import { toast, toastError } from "@/packages/brand/react/Toaster";

type Role = "admin" | "member";
type Status = "active" | "invited" | "deactivated";
type StaffEntry = { id: string; email: string; name: string; role: Role; status: Status; inboxIds: string[] };

const STATUS_WORDS: Record<Status, string> = { active: "Active", invited: "Invited", deactivated: "Disabled" };
/** Invited is "not started yet"; disabled is an access that was deliberately ended. */
const STATUS_TONE: Record<Status, ChipTone> = { active: "success", invited: "warning", deactivated: "danger" };

/**
 * `adminUrl` is Codefox Admin's address while Admin manages the people (`STAFF_MANAGED_BY=admin`,
 * read on the server in `app/settings/page.tsx`), and null while Culpeo manages its own.
 *
 * A connected product has no People controls of its own (product owner), so with it
 * set the role goes read-only, the form that adds a person is not drawn, and the notice says where
 * both are done instead. What stays is the one choice that is Culpeo's: which inboxes each person
 * sees, which is why the tab then reads "Inboxes".
 *
 * `statusInAdmin` takes Enable and Disable away too. It is its own switch because Admin can only
 * switch a person off here once the access feed is paired and enforcing (`centralStatusGovernance`,
 * `lib/access/feed.ts`); until then Disable is the one way to remove a leaver, and it stays.
 */
export function StaffSettings({ workspace, adminUrl, statusInAdmin = false }: { workspace: StaffWorkspace; adminUrl: string | null; statusInAdmin?: boolean }) {
  return (
    <SettingsScreen
      title={adminUrl ? INBOXES_TAB : "People"}
      description={
        !adminUrl
          ? "Add teammates, choose who can manage Culpeo, grant them inboxes, and disable access when someone leaves. Disabling ends their sessions at once."
          : statusInAdmin
            ? "Choose which inboxes each person sees. People are added, given a role and switched off in Foxden Admin."
            : "Choose which inboxes each person sees, and disable access when someone leaves. Disabling ends their sessions at once. People are added and given a role in Foxden Admin."
      }
      managedBy="manage staff"
      admin={workspace.user.role === "admin"}
    >
      <StaffCard userId={workspace.user.id} inboxes={workspace.inboxes} adminUrl={adminUrl} statusInAdmin={statusInAdmin} />
    </SettingsScreen>
  );
}

const EMPTY_FORM = { email: "", name: "", password: "", role: "member" as Role };

/**
 * A temporary password nobody has to invent. The operator shares it out of band and the
 * person changes it; what matters is that it is long and not a word, which is exactly the
 * thing a human typing into this field gets wrong.
 */
function temporaryPassword(): string {
  const alphabet = "abcdefghijkmnopqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return [...bytes].map((byte, i) => (i > 0 && i % 6 === 0 ? "-" : "") + alphabet[byte % alphabet.length]).join("");
}

function StaffCard({ userId, inboxes, adminUrl, statusInAdmin }: { userId: string; inboxes: StaffWorkspace["inboxes"]; adminUrl: string | null; statusInAdmin: boolean }) {
  const headers = { "X-Communications-User": userId };
  const [staff, setStaff] = useState<StaffEntry[]>();
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [status, setStatus] = useState("");

  function load() {
    return api<StaffEntry[]>("/staff", { headers })
      .then((data) => {
        setStaff(data);
        setLoadError("");
      })
      // With the list already drawn (a reload after a change), keep it and say so rather than swap it for the notice.
      .catch((err) => (staff ? toastError("The staff list did not refresh.", err) : setLoadError(errorMessage(err))));
  }
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function createStaff(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    setError("");
    try {
      await write("/staff", form, "POST", headers);
      toast(`${form.name.trim()} added.`, { tone: "success" });
      setForm(EMPTY_FORM);
      await load();
    } catch (err) {
      setError(errorMessage(err));
      toastError(`Could not add ${form.name.trim() || "the account"}`, err);
    } finally {
      setCreating(false);
    }
  }

  // The row's own refusal, in words: the toast's description.
  function refusal(err: unknown): unknown {
    return err instanceof ApiError && err.code === "auth.last_admin"
      ? "This is the only person who can manage Culpeo. Give someone else that level first."
      : err;
  }
  const nameOf = (id: string) => staff?.find((person) => person.id === id)?.name ?? "That account";

  // Run from RowActions, which answers: its `done` toast, or the refusal thrown here.
  async function setActive(id: string, active: boolean) {
    setBusyId(id);
    try {
      await write(`/staff/${id}`, { active }, "PATCH", headers);
      await load();
    } catch (err) {
      throw refusal(err);
    } finally {
      setBusyId(null);
    }
  }

  async function setRole(id: string, role: Role) {
    setBusyId(id);
    setNotice("");
    try {
      setNotice(strandedNotice(await write<StaffEntry>(`/staff/${id}/role`, { role }, "PATCH", headers)));
      toast(`${nameOf(id)} ${role === "admin" ? "can now manage Culpeo" : "can now use Culpeo"}.`, { tone: "success" });
      await load();
    } catch (err) {
      toastError(`${nameOf(id)}'s role did not change.`, refusal(err));
    } finally {
      setBusyId(null);
    }
  }

  // Cheap to put back, so it offers Undo rather than asking first.
  async function toggleInbox(id: string, inboxId: string, grant: boolean) {
    const name = nameOf(id);
    const inbox = inboxes.find((item) => item.id === inboxId)?.name ?? "that inbox";
    setBusyId(id);
    setNotice("");
    try {
      await write(`/staff/${id}/inbox-grants`, { inboxId, action: grant ? "grant" : "revoke" }, "POST", headers);
      toast(grant ? `${name} can now see ${inbox}.` : `${name} no longer sees ${inbox}.`, {
        action: { label: "Undo", onClick: () => void toggleInbox(id, inboxId, !grant) },
      });
      await load();
    } catch (err) {
      toastError(`${name}'s access to ${inbox} did not change.`, err);
    } finally {
      setBusyId(null);
    }
  }

  // Each filter carries the count it would leave, so a list that came back short says why.
  const counts = useMemo(() => {
    const roles = new Map<string, number>();
    const statuses = new Map<string, number>();
    for (const person of staff ?? []) {
      roles.set(person.role, (roles.get(person.role) ?? 0) + 1);
      statuses.set(person.status, (statuses.get(person.status) ?? 0) + 1);
    }
    return { roles, statuses };
  }, [staff]);

  if (loadError) {
    return (
      <Card role="region" aria-label="People" title="People">
        <ErrorNotice retryLabel="Reload staff" onRetry={() => void load()}>
          {loadError}
        </ErrorNotice>
      </Card>
    );
  }
  if (!staff) {
    return (
      <Loading label="Loading staff">
        <SkeletonCard lines={6} />
      </Loading>
    );
  }

  const needle = query.trim().toLowerCase();
  const shown = staff.filter(
    (person) =>
      (!needle || person.name.toLowerCase().includes(needle) || person.email.toLowerCase().includes(needle)) &&
      (!roleFilter || person.role === roleFilter) &&
      (!status || person.status === status),
  );
  const filtered = Boolean(needle || roleFilter || status);

  return (
    <>
      <Card role="region" aria-label="People" title="People" subtitle={`${staff.length} ${staff.length === 1 ? "account" : "accounts"} on this instance.`}>
        <div className="settings-body">
          {adminUrl && (
            <p className="fx-hint">
              People are managed in Foxden Admin. {statusInAdmin ? "Add a person, set their role or switch them off" : "Add a person or set their role"} at{" "}
              <a href={adminUrl} target="_blank" rel="noreferrer">{adminUrl}</a>; a role applies here at that
              person&rsquo;s next sign-in.{" "}
              {statusInAdmin ? "Which inboxes each person sees is still set here." : "Disabling an account and granting inboxes are still done here."}
            </p>
          )}
          <div className="fx-page-actions">
            <Input
              type="search"
              className="fx-input-sm"
              aria-label="Find a person"
              placeholder="Find a name or an email"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <FilterPicker
              label="Role"
              size="sm"
              value={roleFilter}
              onValueChange={setRoleFilter}
              options={[
                { value: "admin", label: "Can manage", hint: String(counts.roles.get("admin") ?? 0) },
                { value: "member", label: "Can use", hint: String(counts.roles.get("member") ?? 0) },
              ]}
            />
            <FilterPicker
              label="Status"
              size="sm"
              value={status}
              onValueChange={setStatus}
              options={(["active", "invited", "deactivated"] as Status[]).map((value) => ({
                value,
                label: STATUS_WORDS[value],
                hint: String(counts.statuses.get(value) ?? 0),
              }))}
            />
            <span className="fx-hint">
              {shown.length} of {staff.length}
            </span>
          </div>
        </div>
        {shown.length === 0 ? (
          <div className="settings-body">
            <EmptyState
              bare
              filtered={filtered}
              headingLevel={3}
              title="Nobody matches"
              hint="Clear the search or a filter to see the rest of the staff."
            />
          </div>
        ) : (
          <div className="settings-table-scroll">
            <table className="fx-table fx-table-stack">
              <thead>
                <tr>
                  <th>Person</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Inboxes</th>
                  {!statusInAdmin && (
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {shown.map((person) => (
                  <tr key={person.id}>
                    <td className="fx-cell-primary fx-cell-title">
                      {person.name}{" "}
                      {person.id === userId && <Chip tone="accent">You</Chip>}
                      <span className="fx-cell-sub">{person.email}</span>
                    </td>
                    <td data-label="Role">
                      <select
                        className="fx-select fx-input-sm"
                        aria-label={`Role for ${person.name}`}
                        value={person.role}
                        // Disabled rather than replaced by text: the current role stays legible in the place
                        // an administrator looks for it, and the notice above the table is the explanation —
                        // a dead control nobody has explained is worse than no control at all.
                        disabled={busyId === person.id || adminUrl !== null}
                        onChange={(e) => setRole(person.id, e.target.value as Role)}
                      >
                        <option value="member">Can use</option>
                        <option value="admin">Can manage</option>
                      </select>
                    </td>
                    <td className="fx-cell-end">
                      <Chip tone={STATUS_TONE[person.status]} className="fx-chip-dot">
                        {STATUS_WORDS[person.status]}
                      </Chip>
                    </td>
                    <td data-label="Inboxes">
                      {person.role === "admin" ? (
                        <span className="fx-hint">All inboxes</span>
                      ) : (
                        <span className="settings-grants">
                          {inboxes.map((inbox) => (
                            <Checkbox
                              key={inbox.id}
                              size="sm"
                              label={inbox.name}
                              checked={person.inboxIds.includes(inbox.id)}
                              disabled={busyId === person.id || person.status !== "active"}
                              onCheckedChange={(on) => toggleInbox(person.id, inbox.id, on)}
                            />
                          ))}
                        </span>
                      )}
                    </td>
                    {!statusInAdmin && (
                      <td className="fx-cell-end">
                        <RowActions
                          label={`Actions for ${person.name}`}
                          actions={[
                            {
                              label: "Enable",
                              hidden: person.status === "active",
                              disabled: busyId === person.id,
                              run: () => setActive(person.id, true),
                              done: `${person.name} enabled.`,
                            },
                            {
                              label: "Disable",
                              tone: "danger",
                              hidden: person.status !== "active",
                              disabled: busyId === person.id,
                              run: () => setActive(person.id, false),
                              done: `${person.name} disabled.`,
                              confirm: {
                                title: `Disable ${person.name}?`,
                                message: "Their sessions end at once. The account and its history stay, and it can be enabled again.",
                                confirmLabel: "Disable",
                              },
                            },
                          ]}
                        />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="settings-body">
          <FieldError>{error}</FieldError>
          {notice && <p role="status" className="fx-hint">{notice}</p>}
        </div>
      </Card>

      {/* Not drawn while Codefox Admin manages the people: a person is added there and arrives here at their
          first sign-in. The server refuses it too (`provisionUser`). */}
      {!adminUrl && <Card role="region" aria-label="Add a person" title="Add a person" subtitle="There is no invite email: you share the temporary password out of band.">
        <form className="settings-body" onSubmit={createStaff}>
          <fieldset className="fx-fieldset" disabled={creating}>
            <Field label="Name">
              <Input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </Field>
            <Field label="Email">
              <Input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </Field>
            <Field label="Temporary password" hint="At least 12 characters. Generate one rather than inventing it.">
              <div className="settings-row">
                <Input
                  type="text"
                  required
                  minLength={12}
                  autoComplete="off"
                  spellCheck={false}
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                />
                <Button type="button" onClick={() => setForm({ ...form, password: temporaryPassword() })}>
                  Generate
                </Button>
              </div>
            </Field>
            <Field label="Role">
              <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
                <option value="member">Can use</option>
                <option value="admin">Can manage</option>
              </Select>
            </Field>
          </fieldset>
          <div className="fx-page-actions">
            <Button variant="primary" loading={creating} loadingLabel="Adding…">
              Add a person
            </Button>
          </div>
        </form>
      </Card>}
    </>
  );
}
