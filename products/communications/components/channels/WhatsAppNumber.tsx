"use client";
import { useState } from "react";
import { formatRelativeTime } from "@codefox/shared/format";
import { ApiError, errorMessage, write } from "@/lib/client/api";
import type { StaffWorkspace, WhatsAppConnectionView } from "@/lib/client/types";
import { Button, Card, FieldError, Select } from "@/packages/brand/react/controls";
import { CopyField } from "@/packages/brand/react/copy";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Field, Fieldset } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { CardPending, StateChip, useSettings, type StateTone } from "./card";
import "../settings/settings.css";

// The workspace's one WhatsApp number (Meta's Cloud API, through the operator's own Meta app) and the channel its
// messages land in. Drawn only where `COMMUNICATIONS_CONNECTORS` lists WhatsApp.

const EMPTY = { phoneNumberId: "", accessToken: "", appSecret: "", verifyToken: "" };

function stateOf(view: WhatsAppConnectionView): { tone: StateTone; word: string } {
  if (view.state === "active") return view.verifiedAt ? { tone: "success", word: "Connected" } : { tone: "warning", word: "One step left" };
  if (view.state === "token_revoked") return { tone: "danger", word: "Token revoked" };
  if (view.state === "unreadable") return { tone: "danger", word: "Unreadable" };
  return { tone: "quiet", word: "Not connected" };
}

function problem(view: WhatsAppConnectionView): string | null {
  if (view.state === "token_revoked") return "Meta no longer accepts the access token: it expired, was revoked, or lost a permission. Replies already written go out once a working one is pasted.";
  if (view.state === "unreadable") return "This server can't read the stored WhatsApp credentials, as happens when it is restored on a new machine. Paste them again.";
  if (view.state === "active" && view.lastError === "bad_signature") return "Meta's calls fail the signature check, so nothing a customer writes arrives. Paste the App Secret again.";
  if (view.state === "active" && !view.inboxId) return "The number lands in no channel, so messages have nowhere to go. Replace the credentials and choose one.";
  return null;
}

export function WhatsAppNumber({ userId, inboxes, onChange }: { userId: string; inboxes: StaffWorkspace["inboxes"]; onChange: () => void }) {
  const headers = { "X-Communications-User": userId };
  const confirm = useConfirm();
  const { data: view, setData, error: loadError, reload } = useSettings<WhatsAppConnectionView>("/whatsapp/connection", userId);
  const [form, setForm] = useState(EMPTY);
  const [inboxId, setInboxId] = useState<string>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!view) return <CardPending title="WhatsApp number" error={loadError} reload={reload} />;
  const current = view;
  const connected = current.state !== null;
  const landsIn = inboxId ?? current.inboxId ?? inboxes[0]?.id ?? "";
  const state = stateOf(current);
  const wrong = problem(current);

  function show(next: WhatsAppConnectionView) {
    setData(next);
    setForm(EMPTY);
    setInboxId(undefined);
    setOpen(false);
    onChange();
  }

  async function connect() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      show(await write<WhatsAppConnectionView>("/whatsapp/connection", { expectedRevision: current.revision, ...form, inboxId: landsIn }, "PUT", headers));
      toast("WhatsApp is connected. Paste the callback URL into Meta to finish.", { tone: "success" });
    } catch (failure) {
      const said = failure instanceof ApiError && failure.code === "whatsapp_connection_changed" ? "The WhatsApp number changed elsewhere. Refresh this page to load it." : errorMessage(failure);
      setError(said);
      toastError("Could not connect WhatsApp", said);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    const ok = await confirm({
      title: "Disconnect WhatsApp?",
      message: "Culpeo deletes the stored credentials and stops taking messages from this number. Replies waiting to go are cancelled. The conversations stay, and reconnecting the number continues them.",
      confirmLabel: "Disconnect",
    });
    if (!ok || busy) return;
    setBusy(true);
    try {
      show(await write<WhatsAppConnectionView>("/whatsapp/connection", { expectedRevision: current.revision }, "DELETE", headers));
      toast("WhatsApp is disconnected.");
    } catch (failure) {
      toastError("Could not disconnect WhatsApp", failure);
    } finally {
      setBusy(false);
    }
  }

  const field = (key: keyof typeof EMPTY, label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <Input
        type={key === "phoneNumberId" ? "text" : "password"}
        required
        autoComplete="off"
        spellCheck={false}
        value={form[key]}
        onChange={(event) => setForm({ ...form, [key]: event.target.value.trim() })}
      />
    </Field>
  );

  return (
    <Card
      role="region"
      aria-label="WhatsApp number"
      title="WhatsApp number"
      subtitle={connected ? [current.displayNumber, current.verifiedName].filter(Boolean).join(" · ") : "Customers write to your business number, and your team answers here."}
      actions={<StateChip tone={state.tone}>{state.word}</StateChip>}
    >
      {(!open || connected) && (
        <div className="settings-body">
          {wrong && (
            <Alert tone="danger" size="sm">
              {wrong}
            </Alert>
          )}
          {connected && current.inboxId && (
            <p className="fx-hint">
              {`Messages land in ${inboxes.find((inbox) => inbox.id === current.inboxId)?.name ?? "a channel"}${current.lastEventAt ? ` · last one ${formatRelativeTime(current.lastEventAt)}` : ""}. Meta takes a reply only within 24 hours of the customer's last message.`}
            </p>
          )}
          {connected && !current.verifiedAt && (
            /* Not a `Field`: the control is a value beside a button, and a label would point at whichever took the id. */
            <div className="fx-field">
              <span className="fx-label">Callback URL</span>
              <CopyField value={current.webhookUrl} label="Callback URL" action="Copy the callback URL" />
              <p className="fx-hint">
                In Meta, under WhatsApp, Configuration, paste it with your verify token, press Verify and save, then subscribe to <code>messages</code>.
              </p>
            </div>
          )}
          {!open && (
            <div className="fx-page-actions">
              <Button type="button" disabled={busy} onClick={() => setOpen(true)}>
                {connected ? "Replace credentials" : "Connect WhatsApp"}
              </Button>
              {connected && (
                <Button type="button" variant="ghost" disabled={busy} onClick={() => void disconnect()}>
                  Disconnect
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {open && (
        <form
          className="settings-body"
          onSubmit={(event) => {
            event.preventDefault();
            void connect();
          }}
        >
          <Fieldset legend="From your Meta app" disabled={busy}>
            {field("phoneNumberId", "Phone number ID", "WhatsApp, API Setup: the long numeric ID, not the number people dial.")}
            {field("accessToken", "Access token", "A System User's permanent token, with whatsapp_business_messaging and whatsapp_business_management.")}
            {field("appSecret", "App secret", "App settings, Basic.")}
            {field("verifyToken", "Verify token", "Any long random string of your own. Meta asks for the same one.")}
            <Field label="Messages land in">
              <Select value={landsIn} onChange={(event) => setInboxId(event.target.value)}>
                {inboxes.map((inbox) => (
                  <option key={inbox.id} value={inbox.id}>
                    {inbox.name}
                  </option>
                ))}
              </Select>
            </Field>
          </Fieldset>
          <FieldError>{error}</FieldError>
          <div className="fx-page-actions">
            <Button variant="primary" loading={busy} loadingLabel="Checking with Meta…">
              {connected ? "Replace credentials" : "Connect"}
            </Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
