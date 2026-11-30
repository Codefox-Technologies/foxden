"use client";

import { addressWith, personLabel } from "@/lib/guest-label";
import { useState, type FormEvent } from "react";
import type { FieldRow, FieldType } from "@/lib/documents/fields";
import type { AddRecipientInput, RecipientRow } from "@/lib/documents/recipients";
import { isParticipantRole, nextRoleName, RECIPIENT_ROLES, ROLE_LABELS, type RecipientRole } from "@/lib/documents/roles";
import { Person } from "@/packages/brand/react/Avatar";
import { CardBody, CardHeader, SubHead } from "@/packages/brand/react/Card";
import { Button, Card, Chip, IconButton, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import type { PersonHue } from "@/packages/brand/react/person-hues";
import styles from "./builder.module.css";
import { TYPE_ICONS, TYPE_LABELS } from "./FieldPalette";

/**
 * Signers, approvers, viewers and CCs, one card each, with add, edit and
 * remove. A signer's card lists the fields placed for them; approvers,
 * viewers and CCs own no fields. Approvers and viewers keep their place in the
 * signing order, so they list with the signers and say their role.
 *
 * A signer with no fields is the one draft state that passes every control
 * here and then fails at send, so their card says so while the fix — pick
 * them under Placing for, click the page — is one click away.
 *
 * On a template a recipient is a role: its card leads with the role name
 * ("Counterparty signatory"), which is what a draft made from it asks to be
 * filled, and the add and edit forms name it (#1049). The contact is only
 * the role's example.
 */
export default function RecipientPanel({
  recipients,
  hueOf,
  fieldsFor,
  adding,
  onAddingChange,
  onAdd,
  onEdit,
  onRemove,
  currentUser,
  isTemplate = false,
}: {
  recipients: RecipientRow[];
  hueOf: (email: string) => PersonHue | undefined;
  /** The fields placed for a recipient — none is what blocks the send. */
  fieldsFor: (recipientId: string) => FieldRow[];
  /** Whether the add form is open (the pane head's Add recipient opens it). */
  adding: boolean;
  onAddingChange: (open: boolean) => void;
  onAdd: (input: AddRecipientInput) => Promise<boolean>;
  onEdit: (id: string, patch: { name: string; email: string; roleName?: string }) => Promise<boolean>;
  onRemove: (id: string) => void;
  /** The sender, offered as a one-click signer; null on templates, where a
   *  recipient is a role placeholder rather than a real person. */
  currentUser: { name: string; email: string } | null;
  /** A template's recipients are roles: named, and renamed, here. */
  isTemplate?: boolean;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [addingSelf, setAddingSelf] = useState(false);
  // A template's add form: the role kind, and the role name it suggests until the sender types their own.
  const [newRole, setNewRole] = useState<RecipientRole>("signer");
  const [roleNameTyped, setRoleNameTyped] = useState<string | null>(null);
  const suggestedRoleName = nextRoleName(newRole, recipients.map((r) => r.roleName));

  const signers = recipients.filter((r) => r.role === "signer");
  // Everyone with a turn, in list order: the cards the sender reads as "who goes when".
  const participants = recipients.filter((r) => isParticipantRole(r.role));
  const ccs = recipients.filter((r) => r.role === "cc");
  // Both roles, not just signer: the sender showing up as a CC is still
  // "already on this document" and shouldn't be offered again.
  const selfAlreadyOn =
    currentUser != null &&
    recipients.some((r) => r.email.toLowerCase() === currentUser.email.toLowerCase());

  async function handleAddSelf() {
    if (!currentUser) return;
    setAddingSelf(true);
    await onAdd({ name: currentUser.name, email: currentUser.email, role: "signer" });
    setAddingSelf(false);
  }

  async function submitAdd(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setBusy(true);
    const ok = await onAdd({
      name: String(fd.get("name") ?? "").trim(),
      email: String(fd.get("email") ?? "").trim(),
      role: RECIPIENT_ROLES.find((role) => role === fd.get("role")) ?? "signer",
      ...(isTemplate ? { roleName: String(fd.get("roleName") ?? "").trim() || undefined } : {}),
    });
    setBusy(false);
    if (ok) {
      onAddingChange(false);
      setNewRole("signer");
      setRoleNameTyped(null);
    }
  }

  async function submitEdit(e: FormEvent<HTMLFormElement>, id: string) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setBusy(true);
    const ok = await onEdit(id, {
      name: String(fd.get("name") ?? "").trim(),
      email: String(fd.get("email") ?? "").trim(),
      ...(isTemplate ? { roleName: String(fd.get("roleName") ?? "").trim() } : {}),
    });
    setBusy(false);
    if (ok) setEditingId(null);
  }

  function card(r: RecipientRow) {
    if (editingId === r.id) {
      return (
        <Card key={r.id}>
          <CardBody size="sm">
            <form className={styles.form} onSubmit={(e) => void submitEdit(e, r.id)}>
              {isTemplate && (
                <Field label="Role name" required hint="What a draft made from this template asks to be filled.">
                  <Input name="roleName" defaultValue={r.roleName ?? r.name} required pattern=".*\S.*" title="Give the role a name" autoFocus />
                </Field>
              )}
              <Field label="Name" required>
                <Input name="name" defaultValue={r.name} autoFocus={!isTemplate} />
              </Field>
              <Field label="Email" required>
                <Input name="email" type="email" defaultValue={r.email} />
              </Field>
              <div className={styles.formActions}>
                <Button type="submit" loading={busy}>
                  Save
                </Button>
                <Button variant="ghost" onClick={() => setEditingId(null)}>
                  Cancel
                </Button>
              </div>
            </form>
          </CardBody>
        </Card>
      );
    }
    const placed = r.role === "signer" ? fieldsFor(r.id) : [];
    const role = r.role === "approver" || r.role === "viewer" ? ROLE_LABELS[r.role as RecipientRole] : null;
    const who = isTemplate && r.roleName ? r.roleName : personLabel(r.name, r.email);
    return (
      <Card key={r.id}>
        <CardHeader
          title={<Person name={who} size="lg" detail={addressWith(r.email, role)} hue={hueOf(r.email)} />}
          actions={
            <>
              <IconButton aria-label={`Edit ${who}`} onClick={() => setEditingId(r.id)}>
                <Icon name="pencil" />
              </IconButton>
              <IconButton aria-label={`Remove ${who}`} onClick={() => onRemove(r.id)}>
                <Icon name="x" />
              </IconButton>
            </>
          }
        />
        {r.role === "signer" && (
          <CardBody size="sm" className={styles.chips}>
            {placed.length === 0 ? (
              <Chip size="sm" tone="warning" icon={<Icon name="alert" size={12} />}>
                No fields yet
              </Chip>
            ) : (
              placed.map((f) => (
                <Chip key={f.id} size="sm" tone="quiet" icon={<Icon name={TYPE_ICONS[f.type as FieldType] ?? "file"} size={12} />}>
                  {f.label || TYPE_LABELS[f.type as FieldType] || f.type}
                </Chip>
              ))
            )}
          </CardBody>
        )}
      </Card>
    );
  }

  return (
    <>
      {/* At the top, under the control that opened it: the form and the
          button that summons it stay adjacent. */}
      {adding && (
        <Card>
          <CardHeader title={signers.length === 0 ? "Who signs this?" : "New recipient"} />
          <CardBody size="sm">
            <form className={styles.form} onSubmit={(e) => void submitAdd(e)}>
              {isTemplate && (
                <Field label="Role name" required hint="What a draft made from this template asks to be filled, e.g. Counterparty signatory.">
                  <Input
                    name="roleName"
                    required
                    pattern=".*\S.*"
                    title="Give the role a name"
                    autoFocus
                    value={roleNameTyped ?? suggestedRoleName}
                    onChange={(e) => setRoleNameTyped(e.target.value)}
                  />
                </Field>
              )}
              <Field label="Name" required>
                <Input name="name" autoFocus={!isTemplate} />
              </Field>
              <Field label="Email" required>
                <Input name="email" type="email" placeholder="name@company.com" />
              </Field>
              <Field label="Role">
                <Select
                  name="role"
                  value={newRole}
                  onChange={(e) => setNewRole(RECIPIENT_ROLES.find((role) => role === e.target.value) ?? "signer")}
                >
                  <option value="signer">Signer, fills and signs</option>
                  <option value="approver">Approver, approves or declines (no fields)</option>
                  <option value="viewer">Viewer, must confirm they have read it (no fields)</option>
                  <option value="cc">CC, gets the finished copy</option>
                </Select>
              </Field>
              <div className={styles.formActions}>
                <Button type="submit" loading={busy}>
                  Add
                </Button>
                <Button variant="ghost" onClick={() => onAddingChange(false)}>
                  Cancel
                </Button>
              </div>
            </form>
          </CardBody>
        </Card>
      )}

      {participants.map(card)}
      {currentUser && !selfAlreadyOn && (
        <Button
          variant="dashed"
          block
          leading={<Icon name="plus" />}
          loading={addingSelf}
          onClick={() => void handleAddSelf()}
        >
          I sign too ({currentUser.name})
        </Button>
      )}
      {ccs.length > 0 && (
        <>
          <SubHead>CC</SubHead>
          {ccs.map(card)}
        </>
      )}
    </>
  );
}
