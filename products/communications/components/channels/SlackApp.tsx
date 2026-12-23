"use client";
import { useState } from "react";
import { formatDate, formatDateTime, formatRelativeTime } from "@codefox/shared/format";
import { ApiError, errorMessage, write } from "@/lib/client/api";
import type { SlackConnectionView } from "@/lib/client/types";
import { Button, Card, FieldError, Select } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Field, Fieldset } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { CardPending, StateChip, updates, useSettings, type StateTone } from "./card";
import "../settings/settings.css";

// The workspace's one Slack app: connecting it, what is wrong with it, and disconnecting it. Which channel posts where
// is each channel's own (`SlackChannel.tsx`).

const EMPTY = { botToken: "", signingSecret: "", appToken: "" };

const STATE: Record<SlackConnectionView["state"], { tone: StateTone; word: string }> = {
  active: { tone: "success", word: "Connected" },
  token_revoked: { tone: "danger", word: "Token revoked" },
  unreadable: { tone: "danger", word: "Unreadable" },
  not_connected: { tone: "quiet", word: "Not connected" },
};

/** What stops the app working, one sentence each; none when it works. */
function problems(view: SlackConnectionView): string[] {
  if (view.state === "token_revoked")
    return [`Slack no longer accepts this app's token: it was uninstalled, reinstalled or revoked. ${updates(view.held)} waiting go out once a working token is pasted.`];
  if (view.state === "unreadable") return ["This server can't read the stored Slack credentials, as happens when it is restored on a new machine. Paste them again."];
  if (view.state !== "active") return [];
  const lines: string[] = [];
  const { slow, noEvents, badSignatureAt, socketSilentSince } = view.degraded;
  if (slow) lines.push(`Slack is taking posts slowly: ${updates(slow.waiting)} waiting, the oldest from ${formatDateTime(slow.oldest)}. Culpeo keeps trying.`);
  if (view.transport === "socket") {
    if (!view.socketSeenAt) lines.push("Culpeo has not opened its connection to Slack yet, so nothing typed there comes back. Check that the worker is running and that the app-level token has connections:write.");
    else if (socketSilentSince) lines.push(`Culpeo has been cut off from Slack since ${formatDateTime(socketSilentSince)}, so nothing typed there comes back.`);
  } else if (!view.httpsAvailable) {
    lines.push("Slack can't reach this http:// address, so nothing typed there comes back. Replace the credentials with those of a Socket Mode app.");
  } else if (!view.urlVerifiedAt) {
    lines.push("One step is left in Slack: in your app, open Event Subscriptions and press Verify beside the Request URL.");
  } else if (noEvents) {
    lines.push(`Nothing typed in Slack is reaching Culpeo: ${noEvents.posted} posts since ${formatDateTime(noEvents.since)}, and no events back. Check Event Subscriptions in your app.`);
  }
  if (badSignatureAt) lines.push("Slack's requests fail the signature check: paste the signing secret again.");
  return lines;
}

export function SlackApp({ userId, onChange }: { userId: string; onChange: () => void }) {
  const headers = { "X-Communications-User": userId };
  const confirm = useConfirm();
  const { data: view, setData, error: loadError, reload } = useSettings<SlackConnectionView>("/slack/connection", userId);
  const [form, setForm] = useState(EMPTY);
  // How Slack reaches Culpeo, once somebody chose here; until then, the connection's own (Socket Mode on http://).
  const [chosen, setChosen] = useState<"http" | "socket">();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!view) return <CardPending title="Slack app" error={loadError} reload={reload} />;
  const current = view;
  const transport = chosen ?? (current.httpsAvailable ? current.transport : "socket");
  const connected = current.state !== "not_connected";
  const wrong = problems(current);

  function show(next: SlackConnectionView) {
    setData(next);
    setForm(EMPTY);
    setChosen(undefined);
    setOpen(false);
    onChange();
  }

  async function connect(confirmWorkspaceChange = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await write<SlackConnectionView>(
        "/slack/connection",
        {
          expectedRevision: current.revision,
          transport,
          botToken: form.botToken.trim(),
          ...(form.signingSecret.trim() ? { signingSecret: form.signingSecret.trim() } : {}),
          ...(form.appToken.trim() ? { appToken: form.appToken.trim() } : {}),
          ...(confirmWorkspaceChange ? { confirmWorkspaceChange: true } : {}),
        },
        "PUT",
        headers,
      );
      show(next);
      toast("Slack is connected. Open a channel to choose where its threads go.", { tone: "success" });
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "slack_workspace_change") {
        setBusy(false);
        if (await confirm({ title: "Connect a different workspace?", message: `${failure.message} Threads in the old workspace are no longer followed.`, confirmLabel: "Connect" })) return connect(true);
        return;
      }
      const said = failure instanceof ApiError && failure.code === "slack_connection_changed" ? "The Slack app changed elsewhere. Refresh this page to load it." : errorMessage(failure);
      setError(said);
      toastError("Could not connect Slack", said);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    const ok = await confirm({
      title: "Disconnect Slack?",
      message: "Culpeo deletes the stored credentials and stops posting. Updates waiting to go are cancelled. Threads already in Slack stay there, and reconnecting the same workspace continues them.",
      confirmLabel: "Disconnect",
    });
    if (!ok || busy) return;
    setBusy(true);
    try {
      show(await write<SlackConnectionView>("/slack/connection", { expectedRevision: current.revision }, "DELETE", headers));
      toast("Slack is disconnected.");
    } catch (failure) {
      toastError("Could not disconnect Slack", failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      role="region"
      aria-label="Slack app"
      title="Slack app"
      subtitle={connected && current.workspace ? current.workspace.name : "Your team answers from Slack, in a thread per conversation."}
      actions={<StateChip tone={STATE[current.state].tone}>{STATE[current.state].word}</StateChip>}
    >
      {(!open || connected) && (
        <div className="settings-body">
          {wrong.length > 0 && (
            <Alert tone={current.state === "active" ? "warning" : "danger"} size="sm">
              {wrong.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </Alert>
          )}
          {connected && (
            <p className="fx-hint">
              {current.connectedBy ? `Connected by ${current.connectedBy}` : "Connected"}
              {current.connectedAt ? ` on ${formatDate(current.connectedAt)}` : ""}
              {current.lastEventAt ? ` · last heard from Slack ${formatRelativeTime(current.lastEventAt)}` : ""}
            </p>
          )}
          {!open && (
            <div className="fx-page-actions">
              <Button type="button" disabled={busy} onClick={() => setOpen(true)}>
                {connected ? "Replace credentials" : "Connect Slack"}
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
          <ol className="settings-steps">
            {!connected && (
              <li>
                <a href={(transport === "http" && current.createAppUrls.http) || current.createAppUrls.socket} target="_blank" rel="noreferrer">
                  Create the app in Slack
                </a>
                . It opens already filled in: choose your workspace, press Create, then Install to Workspace.
              </li>
            )}
            {transport === "socket" ? (
              <li>
                Copy the Bot User OAuth Token (OAuth &amp; Permissions), and an app-level token with <code>connections:write</code> (Basic Information).
              </li>
            ) : (
              <li>Copy the Bot User OAuth Token (OAuth &amp; Permissions) and the Signing Secret (Basic Information).</li>
            )}
            {transport === "http" && (
              <li>
                Once connected, press Verify in the app&apos;s Event Subscriptions. The addresses are <code>{current.requestUrls.events}</code> and, for
                Interactivity, <code>{current.requestUrls.interactivity}</code>.
              </li>
            )}
          </ol>
          <Fieldset legend="Credentials" disabled={busy}>
            {current.httpsAvailable && (
              <Field label="How Slack reaches Culpeo" hint={transport === "socket" ? "Culpeo opens the connection, so nothing outside needs to reach this server." : undefined}>
                <Select value={transport} onChange={(event) => setChosen(event.target.value as "http" | "socket")}>
                  <option value="http">Slack calls this address</option>
                  <option value="socket">Culpeo connects to Slack (Socket Mode)</option>
                </Select>
              </Field>
            )}
            <Field label="Bot token">
              <Input type="password" required autoComplete="off" spellCheck={false} placeholder="xoxb-…" value={form.botToken} onChange={(event) => setForm({ ...form, botToken: event.target.value })} />
            </Field>
            {transport === "socket" ? (
              <Field label="App-level token">
                <Input type="password" autoComplete="off" spellCheck={false} placeholder={current.appToken.set ? "Unchanged unless you paste a new one" : "xapp-…"} value={form.appToken} onChange={(event) => setForm({ ...form, appToken: event.target.value })} />
              </Field>
            ) : (
              <Field label="Signing secret">
                <Input type="password" autoComplete="off" spellCheck={false} placeholder={connected ? "Unchanged unless you paste a new one" : ""} value={form.signingSecret} onChange={(event) => setForm({ ...form, signingSecret: event.target.value })} />
              </Field>
            )}
          </Fieldset>
          <FieldError>{error}</FieldError>
          <div className="fx-page-actions">
            <Button variant="primary" loading={busy} loadingLabel="Checking with Slack…">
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
