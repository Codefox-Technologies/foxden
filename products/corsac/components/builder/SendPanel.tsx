"use client";

import { addressWith, personLabel } from "@/lib/guest-label";
import { useState } from "react";
import {
  sendDocumentAction,
  setAccessCodeAction,
  updateSendSettingsAction,
} from "@/app/(dashboard)/documents/actions";
import { attempt } from "@/lib/attempt";
import { ACCESS_CODE_MAX_LENGTH, ACCESS_CODE_MIN_LENGTH } from "@/lib/access-code-rule";
import type { RecipientRow } from "@/lib/documents/recipients";
import { ROLE_LABELS } from "@/lib/documents/roles";
import { Avatar, Person } from "@/packages/brand/react/Avatar";
import { SubHead } from "@/packages/brand/react/Card";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";
import { Alert } from "@/packages/brand/react/Notice";
import MailOffHowTo from "@/components/dashboard/MailOffHowTo";
import type { PersonHue } from "@/packages/brand/react/person-hues";
import { SortableList } from "@/packages/brand/react/SortableList";
import { SubmitChordHint, SUBMIT_CHORD_ARIA, useChordSubmit } from "@/packages/brand/react/submit-chord";
import styles from "./builder.module.css";

function toLocalInput(d: Date | null): string {
  if (!d) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export default function SendPanel({
  docId,
  docTitle,
  ordering,
  signers,
  participants,
  signersWithoutFields,
  hueOf,
  onPlaceFields,
  initialSubject,
  initialMessage,
  initialOtpRequired,
  initialSignersMayDelegate,
  initialExpiresAt,
  mailOff,
  mailSetupHref,
  onClose,
}: {
  docId: string;
  docTitle: string;
  ordering: "parallel" | "sequential";
  signers: RecipientRow[];
  participants: RecipientRow[];
  /** The service refuses the send on these. */
  signersWithoutFields: RecipientRow[];
  hueOf: (email: string) => PersonHue | undefined;
  onPlaceFields: (recipientId: string) => void;
  initialSubject: string;
  initialMessage: string;
  initialOtpRequired: boolean;
  initialSignersMayDelegate: boolean;
  initialExpiresAt: Date | null;
  mailOff: boolean;
  /** Admin's email setup page, or null running alone (`MailOffHowTo`). */
  mailSetupHref: string | null;
  onClose: () => void;
}) {
  const [order, setOrder] = useState(participants.map((s) => ({ id: s.id, label: s.name, row: s })));
  // The message stays empty on purpose: it goes out over the sender's name, so we do not write it for them.
  const [subject, setSubject] = useState(initialSubject || `Please sign: ${docTitle}`);
  const [message, setMessage] = useState(initialMessage);
  const [otpRequired, setOtpRequired] = useState(initialOtpRequired);
  const [signersMayDelegate, setSignersMayDelegate] = useState(initialSignersMayDelegate);
  // Never read back from the server: only a hash is stored, so a signer who has a code shows blank and keeps it
  // unless a new one is typed.
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [expiry, setExpiry] = useState(toLocalInput(initialExpiresAt));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setError(null);
    const typed = signers
      .map((s) => ({ signer: s, code: (codes[s.id] ?? "").trim() }))
      .filter((c) => c.code !== "");
    const short = typed.find(
      (c) => c.code.length < ACCESS_CODE_MIN_LENGTH || c.code.length > ACCESS_CODE_MAX_LENGTH,
    );
    if (short) {
      setError(
        `The access code for ${short.signer.name} must be ${ACCESS_CODE_MIN_LENGTH} to ${ACCESS_CODE_MAX_LENGTH} characters`,
      );
      return;
    }
    setSending(true);
    // A refusal or a failed request is said in the drawer's alert and in a toast.
    for (const { signer, code } of typed) {
      const res = await attempt(`Could not save the access code for ${signer.name}`, () =>
        setAccessCodeAction(docId, signer.id, code),
      );
      if (res.error) {
        setError(res.error);
        setSending(false);
        return;
      }
    }
    const settings = await attempt("Could not save the send settings", () =>
      updateSendSettingsAction(docId, {
        ordering,
        emailSubject: subject.trim() || null,
        emailMessage: message.trim() || null,
        otpRequired,
        signersMayDelegate,
        expiresAt: expiry === "" ? null : new Date(expiry),
        signerOrder: order.map((o) => o.id),
      }),
    );
    if (settings.error) {
      setError(settings.error);
      setSending(false);
      return;
    }
    const res = await attempt(`Could not send ${docTitle}`, () => sendDocumentAction(docId));
    if (res?.error) {
      setError(res.error);
      setSending(false);
    }
  }

  // The same condition as the button, so the Cmd/Ctrl+Enter chord cannot send a document with a signer who has
  // no fields.
  const canSend = !sending && signers.length > 0 && signersWithoutFields.length === 0;
  const onChordKeyDown = useChordSubmit(canSend && (() => void send()));
  const person = (r: RecipientRow) => {
    const role = r.role === "approver" || r.role === "viewer" ? ROLE_LABELS[r.role] : null;
    return <Person name={personLabel(r.name, r.email)} detail={addressWith(r.email, role ?? undefined)} hue={hueOf(r.email)} />;
  };

  return (
    <Dialog open onClose={onClose}>
      <DialogContent variant="drawer" onKeyDown={onChordKeyDown}>
        <DrawerHeader title="Review and send" />
        <div className={styles.sendBody}>
          {mailOff && (
            <Alert data-testid="send-mail-off" tone="warning" live="off" title="Mail is off: nobody will be emailed">
              Sending opens the document for signature. You then copy each signer&apos;s link from the document page and
              pass it on yourself, and a one-time email code cannot arrive. <MailOffHowTo adminHref={mailSetupHref} />
            </Alert>
          )}
          {signersWithoutFields.length > 0 && (
            <Alert
              tone="warning"
              live="assertive"
              title={
                signersWithoutFields.length === 1
                  ? "One signer has nothing to fill"
                  : `${signersWithoutFields.length} signers have nothing to fill`
              }
            >
              Every signer needs at least one required field before the document can go out, or they could finish without signing.
              <List variant="dense" label="Signers with nothing to fill">
                {signersWithoutFields.map((s) => (
                  <ListItem
                    key={s.id}
                    title={personLabel(s.name, s.email)}
                    sub={addressWith(s.email)}
                    trail={
                      <Button size="xs" onClick={() => onPlaceFields(s.id)}>
                        Place fields
                      </Button>
                    }
                  />
                ))}
              </List>
            </Alert>
          )}

          <section className={styles.sendSection}>
            <SubHead>Signing order</SubHead>
            {ordering === "sequential" ? (
              <>
                <p className="fx-hint">Invites go out one at a time, in this order. Drag, or Alt and an arrow key, to change it.</p>
                <SortableList label="Signing order" items={order} onReorder={setOrder} renderItem={(o) => person(o.row)} />
              </>
            ) : (
              <>
                <p className="fx-hint">Everyone is invited at once.</p>
                <List variant="dense" label="Signers">
                  {participants.map((r) => (
                    <ListItem
                      key={r.id}
                      title={personLabel(r.name, r.email)}
                      sub={addressWith(r.email, r.role === "approver" || r.role === "viewer" ? ROLE_LABELS[r.role] : undefined)}
                      lead={<Avatar name={r.name} size="md" hue={hueOf(r.email)} />}
                    />
                  ))}
                </List>
              </>
            )}
          </section>

          <section className={styles.sendSection}>
            <SubHead>Email</SubHead>
            <Field label="Subject">
              <Input value={subject} placeholder="Please sign: …" onValueChange={setSubject} />
            </Field>
            <Field label="Message" optional hint="A note to include in the invite.">
              <Textarea value={message} autoGrow maxRows={10} onValueChange={setMessage} />
            </Field>
          </section>

          <section className={styles.sendSection}>
            <SubHead>Security</SubHead>
            <Checkbox label="Require a one-time email code" checked={otpRequired} onCheckedChange={setOtpRequired} />
            <Checkbox
              label="Signers may delegate"
              description="A signer who has not started can ask someone else to sign in their place. You are told, and the certificate records it."
              checked={signersMayDelegate}
              onCheckedChange={setSignersMayDelegate}
            />
            <p className="fx-hint">
              An access code is a second step you share with the signer yourself, by phone or chat, so the
              inbox alone is not enough. It is checked before the document is shown, and is never emailed or
              displayed again. Leave blank for none.
            </p>
            {signers.map((s) => (
              <Field
                key={s.id}
                label={`Access code for ${s.name}`}
                optional
                hint={s.authMethod === "email_link_code" ? "An access code is already set. Type a new one to replace it." : undefined}
              >
                <Input
                  autoComplete="off"
                  maxLength={ACCESS_CODE_MAX_LENGTH}
                  value={codes[s.id] ?? ""}
                  onValueChange={(v) => setCodes((c) => ({ ...c, [s.id]: v }))}
                />
              </Field>
            ))}
          </section>

          <section className={styles.sendSection}>
            <SubHead>Deadline</SubHead>
            <Field label="Signing deadline" hint="Leave blank for no deadline.">
              <Input type="datetime-local" value={expiry} min={toLocalInput(new Date())} onValueChange={setExpiry} />
            </Field>
          </section>

          {error && (
            <Alert tone="danger" size="sm" live="assertive">
              {error}
            </Alert>
          )}
        </div>
        <div className={styles.sendFoot}>
          <Button onClick={onClose} disabled={sending}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void send()}
            disabled={!canSend}
            loading={sending}
            aria-keyshortcuts={SUBMIT_CHORD_ARIA}
            leading={<Icon name="send" />}
            trailing={!sending && <SubmitChordHint className="fx-kbd" />}
          >
            Send
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
