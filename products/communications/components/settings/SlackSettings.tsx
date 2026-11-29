"use client";
import { useEffect, useState } from "react";
import { formatDate, formatDateTime, formatRelativeTime } from "@codefox/shared/format";
import { api, ApiError, errorMessage, write } from "@/lib/client/api";
import type { SlackConnectionView, StaffWorkspace } from "@/lib/client/types";
import { Button, Card, FieldError, Select } from "@/packages/brand/react/controls";
import { Field, Fieldset } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Loading, SkeletonCard } from "@/packages/brand/react/Skeleton";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { useDebounced } from "@/packages/brand/react/use-debounced";
import { Alert } from "@/packages/brand/react/Notice";
import { toastError } from "@/packages/brand/react/Toaster";
import { ErrorNotice } from "../ErrorNotice";
import { SettingsScreen, StateChip, type ConnectorTone } from "./SettingsScreen";
import { SlackInboxCard } from "./SlackInboxCard";
import { SlackDeliveryQueue, updates } from "./SlackDeliveryQueue";
import "./settings.css";

// Settings › Slack. The Slack app (a thread per conversation, mirrored from Culpeo), notifications
// through an incoming webhook, a card per inbox choosing between them, and the unsent updates list. Replies from
// Slack and the card's buttons arrive in later slices of the same design.
//
// The per-inbox card and the queue are their own files (`SlackInboxCard.tsx`,
// `SlackDeliveryQueue.tsx`): this one was 1018 lines of four screens' worth of state in one module. The split is
// along the sections that were already here — nothing new stands between them.

export function SlackSettings({ workspace }: { workspace: StaffWorkspace }) {
  // Saving an inbox can hold, release or cancel deliveries, so the unsent list reloads after every save or test; a
  // connection change reloads the inbox cards too.
  const [changes, setChanges] = useState(0);
  const changed = () => setChanges((n) => n + 1);
  // The inbox cards wait for the connection (they say what an app inbox needs), and start afresh when it changes.
  const [connection, setConnection] = useState<SlackConnectionView | null>();
  return (
    <SettingsScreen
      title="Slack"
      description="Tell your team in Slack when a conversation needs people, and mirror it there as a thread. Each inbox chooses where it goes and how much of the conversation leaves."
      managedBy="manage Slack"
      admin={workspace.user.role === "admin"}
    >
      <SlackAppConnection userId={workspace.user.id} onChange={(next) => { setConnection(next); changed(); }} />
      <WebhookSetup userId={workspace.user.id} />
      {connection !== undefined && workspace.inboxes.map((inbox) => (
        <SlackInboxCard key={`${inbox.id}:${connection?.state ?? ""}:${connection?.workspace?.id ?? ""}`} inboxId={inbox.id} name={inbox.name} userId={workspace.user.id} connection={connection ?? undefined} onChange={changed} />
      ))}
      <SlackDeliveryQueue userId={workspace.user.id} changes={changes} />
    </SettingsScreen>
  );
}

function CreateAppButton({ userId, variant, label, name }: { userId: string; variant: "notifications" | "app" | "socket"; label: string; name: string }) {
  const settled = useDebounced(name, 300);
  const [link, setLink] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    api<{ createUrl: string }>(`/slack/manifest?variant=${variant}&name=${encodeURIComponent(settled)}`, { headers: { "X-Communications-User": userId } })
      .then((data) => !cancelled && setLink(data.createUrl))
      .catch((err) => {
        if (cancelled) return;
        setLink(undefined);
        // Otherwise the button just greys out, with nothing to say why.
        toastError("The Slack app link could not be prepared.", err, { id: `culpeo:slack-manifest:${variant}` });
      });
    return () => {
      cancelled = true;
    };
  }, [settled, userId, variant]);
  return (
    <a className="fx-btn" href={link} aria-disabled={!link} target="_blank" rel="noreferrer">
      {label}
    </a>
  );
}

type Credentials = { botToken: string; signingSecret: string; appToken: string };

/** The word and the tone beside the card's title, which is what an operator scans the page for. */
function stateOf(view: SlackConnectionView): { tone: ConnectorTone; word: string } {
  if (view.state === "active") return { tone: "success", word: "Connected" };
  if (view.state === "token_revoked") return { tone: "danger", word: "Token revoked" };
  if (view.state === "unreadable") return { tone: "danger", word: "Unreadable" };
  return { tone: "quiet", word: "Not connected" };
}

function SlackAppConnection({ userId, onChange }: { userId: string; onChange: (view: SlackConnectionView | null) => void }) {
  const headers = { "X-Communications-User": userId };
  const confirm = useConfirm();
  const [view, setView] = useState<SlackConnectionView>();
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const [name, setName] = useState("Culpeo Agent");
  const [form, setForm] = useState<Credentials>({ botToken: "", signingSecret: "", appToken: "" });
  // How Slack reaches Culpeo. Socket Mode is the only choice on an http:// instance and the default there (§4).
  const [transport, setTransport] = useState<"http" | "socket">("http");
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const show = (next: SlackConnectionView) => {
    setView(next);
    setTransport(next.transport);
    onChange(next);
  };
  useEffect(() => {
    let cancelled = false;
    api<SlackConnectionView>("/slack/connection", { headers })
      .then((data) => {
        if (cancelled) return;
        setLoadError("");
        show(data);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(errorMessage(err));
        onChange(null);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, reload]);
  if (loadError)
    return (
      <Card role="region" aria-label="Slack app" title="Slack app">
        <ErrorNotice retryLabel="Reload the Slack app" onRetry={() => setReload((n) => n + 1)}>
          {loadError}
        </ErrorNotice>
      </Card>
    );
  // Bars, not the word "Loading": a not-yet-loaded Slack app used to read
  // exactly like a workspace that is simply not connected.
  if (!view)
    return (
      <Loading label="Loading the Slack app">
        <SkeletonCard lines={5} />
      </Loading>
    );
  const current = view;

  async function connect(confirmWorkspaceChange = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    setSaved("");
    try {
      const next = await write<SlackConnectionView>("/slack/connection", {
        expectedRevision: current.revision,
        transport,
        botToken: form.botToken.trim(),
        ...(form.signingSecret.trim() ? { signingSecret: form.signingSecret.trim() } : {}),
        ...(form.appToken.trim() ? { appToken: form.appToken.trim() } : {}),
        ...(confirmWorkspaceChange ? { confirmWorkspaceChange: true } : {}),
      }, "PUT", headers);
      setForm({ botToken: "", signingSecret: "", appToken: "" });
      setReplacing(false);
      setSaved(current.state === "not_connected" ? "Connected." : "Credentials replaced.");
      show(next);
    } catch (err) {
      if (err instanceof ApiError && err.code === "slack_workspace_change") {
        setBusy(false);
        if (await confirm({ title: "Connect a different workspace?", message: `${err.message} Thread mappings for the old workspace are deleted.`, confirmLabel: "Connect" })) return connect(true);
        return;
      }
      const said = err instanceof ApiError && err.code === "slack_connection_changed" ? "The Slack connection changed elsewhere. Refresh this page to load it." : errorMessage(err);
      setError(said);
      toastError("Could not connect Slack", said);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (busy) return;
    const ok = await confirm({
      title: "Disconnect Slack?",
      message: "Culpeo deletes the stored token and signing secret and stops posting. Updates waiting to go are cancelled. Threads already in Slack stay there, and reconnecting the same workspace continues them.",
      confirmLabel: "Disconnect",
    });
    if (!ok) return;
    setBusy(true);
    setError("");
    setSaved("");
    try {
      show(await write<SlackConnectionView>("/slack/connection", { expectedRevision: current.revision }, "DELETE", headers));
      setSaved("Disconnected.");
    } catch (err) {
      setError(errorMessage(err));
      toastError("Could not disconnect Slack", err);
    } finally {
      setBusy(false);
    }
  }

  const connected = current.state !== "not_connected";
  const showForm = !connected || replacing;
  const state = stateOf(current);
  return (
    <Card role="region" aria-label="Slack app"
      title="Slack app"
      subtitle={connected && current.workspace ? `${current.workspace.name} · ${current.transport === "socket" ? "Socket Mode" : "events over HTTPS"}` : "A thread per conversation, in your own Slack app."}
      actions={<StateChip tone={state.tone}>{state.word}</StateChip>}
    >
      <div className="settings-body">
        {!connected && (
          <p className="fx-hint">
            Slack isn&apos;t connected. Connect a Slack app to open a thread per conversation and mirror it there, or give an inbox an incoming webhook
            below for notifications only.
          </p>
        )}
        {current.state === "token_revoked" && (
          <Alert tone="danger" size="sm" live="assertive">
            Slack no longer accepts this app&apos;s token: the app was uninstalled or reinstalled, or the token was revoked. {updates(current.held)} waiting and will go out
            once a working token is pasted.
          </Alert>
        )}
        {current.state === "unreadable" && (
          <Alert tone="danger" size="sm" live="assertive">
            This server can&apos;t read the stored Slack credentials. The instance&apos;s APP_SECRET changed, as it does on a restore to a new box. Paste them again.
          </Alert>
        )}
        {current.state === "active" && <Degraded view={current} />}
        {connected && current.workspace && (
          <>
            <p className="fx-hint">
              {current.connectedBy ? `Connected by ${current.connectedBy}` : "Connected"}
              {current.connectedAt ? ` on ${formatDate(current.connectedAt)}` : ""}.
            </p>
            <ul className="settings-checklist" aria-label="Slack checklist">
              <li data-done="true">Credentials accepted by Slack</li>
              {/* Socket Mode has no Request URL: its step is the worker's connection. */}
              {current.transport === "socket" ? (
                <li data-done={String(!!current.socketSeenAt)}>{current.socketSeenAt ? "Worker connected to Slack over Socket Mode" : "Waiting: no worker has opened the Socket Mode connection yet"}</li>
              ) : (
                <li data-done={String(!!current.urlVerifiedAt)}>
                  {current.urlVerifiedAt ? "Request URL verified" : current.httpsAvailable ? "Waiting: in your Slack app, open Event Subscriptions and press Verify (or Retry) beside the Request URL" : "Slack can't send events to this http:// instance, so nothing comes back from Slack over HTTPS. Replace the credentials with a Socket Mode app's to get replies and button presses. Threads still open and mirror."}
                </li>
              )}
              <li data-done={String(!!current.lastEventAt)}>{current.lastEventAt ? `Events arriving · last ${formatRelativeTime(current.lastEventAt)}` : "No events from Slack yet"}</li>
              <li data-done={String(current.waiting + current.held === 0)}>{current.waiting + current.held === 0 ? "No unsent updates" : `${updates(current.waiting + current.held)} not yet in Slack`}</li>
            </ul>
            <details className="settings-more">
              <summary>Recommended in your Slack app</summary>
              <ul className="settings-steps">
                <li>Turn on Delayed Events in Event Subscriptions, so Slack keeps retrying for a day if this server is down.</li>
                <li>Add a second collaborator to the app, so it outlives one person leaving.</li>
                <li>
                  <AppIcon />
                </li>
              </ul>
            </details>
          </>
        )}
        {!connected && (
          <ol className="settings-steps">
            <li>
              Create the app in Slack. The button opens Slack with the app described for this instance: its name, the permissions Culpeo uses
              {transport === "socket" ? " and Socket Mode switched on" : " and the two Request URLs"}. Choose your workspace, review and press Create, then
              Install to Workspace.
              <div className="settings-row">
                <Field label="App name">
                  <Input maxLength={35} value={name} onChange={(e) => setName(e.target.value)} />
                </Field>
                {/* The socket app is offered everywhere; the HTTPS one only where Slack could reach a Request URL. */}
                <CreateAppButton
                  userId={userId}
                  variant={transport === "socket" ? "socket" : "app"}
                  label={transport === "socket" ? "Create the Slack app (Socket Mode)" : "Create the Slack app"}
                  name={name}
                />
              </div>
              {!current.httpsAvailable && (
                <Alert tone="warning" size="sm">
                  Slack sends events only to an https:// address, and this instance&apos;s BASE_URL is http://, so Socket Mode is the only way anything comes
                  back here. The worker opens the connection itself; nothing needs to reach this server.
                </Alert>
              )}
              <AppIcon />
            </li>
            {transport === "socket" ? (
              <>
                <li>
                  Copy the Bot User OAuth Token (OAuth &amp; Permissions). In Basic Information › App-Level Tokens, generate a token with the
                  <code> connections:write</code> scope and copy that too; it starts <code>xapp-</code>. Paste both below and press Connect.
                </li>
                <li>
                  Check that Socket Mode is on and that Interactivity &amp; Shortcuts is on (it needs no URL in this mode). There is no Request URL to verify.
                </li>
              </>
            ) : (
              <>
                <li>Copy the Bot User OAuth Token (OAuth &amp; Permissions) and the Signing Secret (Basic Information › App Credentials), paste them below and press Connect.</li>
                <li>
                  In the app&apos;s Event Subscriptions, press Verify beside the Request URL. Check that Interactivity &amp; Shortcuts is on with Culpeo&apos;s URL, and that
                  OAuth &amp; Permissions lists the bot scopes the manifest asked for.
                </li>
              </>
            )}
          </ol>
        )}
        {connected && current.transport === "http" && (
          <p className="fx-hint">
            Request URLs: events <code>{current.requestUrls.events}</code>, interactivity <code>{current.requestUrls.interactivity}</code>.
          </p>
        )}
        {connected && current.transport === "socket" && (
          <p className="fx-hint">
            Socket Mode: the worker opens the connection, so nothing needs to reach this server.{" "}
            {current.socketSeenAt ? `Last connected ${formatDateTime(current.socketSeenAt)}.` : "No worker has connected yet."}
          </p>
        )}
      </div>
      {showForm && (
        <form
          className="settings-body"
          onSubmit={(e) => {
            e.preventDefault();
            void connect();
          }}
        >
          <Fieldset legend="Credentials" disabled={busy}>
            <Field label="How Slack reaches Culpeo">
              <Select value={transport} onChange={(e) => setTransport(e.target.value as "http" | "socket")}>
                <option value="http" disabled={!current.httpsAvailable}>
                  Events over HTTPS{current.httpsAvailable ? "" : " (needs an https:// address)"}
                </option>
                <option value="socket">Socket Mode: the worker opens the connection</option>
              </Select>
            </Field>
            <Field label="Bot token">
              <Input type="password" autoComplete="off" spellCheck={false} placeholder="xoxb-…" value={form.botToken} onChange={(e) => setForm({ ...form, botToken: e.target.value })} />
            </Field>
            {transport === "socket" ? (
              <Field label="App-level token">
                <Input type="password" autoComplete="off" spellCheck={false} placeholder={current.appToken.set ? "Unchanged unless you paste a new one" : "xapp-…"} value={form.appToken} onChange={(e) => setForm({ ...form, appToken: e.target.value })} />
              </Field>
            ) : (
              <Field label="Signing secret">
                <Input type="password" autoComplete="off" spellCheck={false} value={form.signingSecret} placeholder={connected ? "Unchanged unless you paste a new one" : ""} onChange={(e) => setForm({ ...form, signingSecret: e.target.value })} />
              </Field>
            )}
            <p className="fx-hint">Culpeo checks the token with Slack, stores both encrypted and never shows them again.</p>
          </Fieldset>
          <FieldError>{error}</FieldError>
          <div className="fx-page-actions">
            <Button variant="primary" loading={busy} loadingLabel="Checking with Slack…" disabled={!form.botToken.trim()}>
              {connected ? "Replace credentials" : "Connect"}
            </Button>
            {replacing && (
              <Button type="button" variant="ghost" onClick={() => setReplacing(false)}>
                Cancel
              </Button>
            )}
          </div>
        </form>
      )}
      {(saved || connected) && (
        <div className="settings-body">
          {saved && (
            <p role="status" className="fx-hint">
              {saved}
            </p>
          )}
          {/* While the form is open it shows its own error; a Disconnect that failed has none. */}
          {!showForm && <FieldError>{error}</FieldError>}
          {connected && !replacing && (
            <div className="fx-page-actions">
              <Button type="button" disabled={busy} onClick={() => setReplacing(true)}>
                {current.state === "active" ? "Replace credentials" : "Paste new credentials"}
              </Button>
              <Button type="button" variant="ghost" disabled={busy} onClick={() => void disconnect()}>
                Disconnect
              </Button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

// Slack gives a new app its default icon; this is the one Culpeo's own app wears.
function AppIcon() {
  return (
    <p className="fx-hint">
      <a href="/brand/culpeo-app-icon.png" download>
        Download the app icon
      </a>
      , then upload it in the Slack app under Basic Information › Display Information › App icon, with #8F6295 as the background colour.
    </p>
  );
}

function Degraded({ view }: { view: SlackConnectionView }) {
  const lines: string[] = [];
  if (view.degraded.slow) {
    lines.push(`Slack is accepting posts slowly: ${updates(view.degraded.slow.waiting)} waiting, the oldest from ${formatDateTime(view.degraded.slow.oldest)}. Culpeo keeps retrying; the inbox is unaffected.`);
  }
  if (view.degraded.noEvents) {
    lines.push(`Replies from Slack aren't reaching Culpeo: Culpeo posted ${view.degraded.noEvents.posted} messages since ${formatDateTime(view.degraded.noEvents.since)} and Slack delivered no events. Check that Event Subscriptions shows the Request URL as verified.`);
  }
  if (view.degraded.badSignatureAt) lines.push("Slack's requests fail the signature check: paste the signing secret again.");
  if (view.degraded.socketSilentSince !== undefined && view.transport === "socket" && (view.degraded.socketSilentSince || view.state === "active") && !view.socketSeenAt) {
    lines.push("No worker has opened the Socket Mode connection yet, so nothing comes back from Slack. Check that the worker is running and that the app-level token has the connections:write scope.");
  } else if (view.degraded.socketSilentSince) {
    lines.push(`The worker hasn't been connected to Slack since ${formatDateTime(view.degraded.socketSilentSince)} (Socket Mode), so nothing comes back from Slack.`);
  }
  if (!lines.length) return null;
  return (
    <Alert tone="warning" size="sm">
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </Alert>
  );
}

function WebhookSetup({ userId }: { userId: string }) {
  const [name, setName] = useState("Culpeo Agent");
  return (
    <Card role="region" aria-label="Notifications through an incoming webhook"
      title="Notifications through an incoming webhook"
      subtitle="One message per conversation that needs people. Nothing comes back from Slack this way."
    >
      <div className="settings-body">
        <p className="fx-hint">
          An inbox with an incoming webhook posts one message to a Slack channel each time a conversation there needs people: the agent hands it
          over, a new conversation arrives that people answer, or the visitor reopens a resolved one.
        </p>
        <ol className="settings-steps">
          <li>
            Create a Slack app for notifications. The button opens Slack with the app already described for this instance: choose your workspace
            and press Create.
            <div className="settings-row">
              <Field label="App name">
                <Input maxLength={35} value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
              <CreateAppButton userId={userId} variant="notifications" label="Create the app in Slack" name={name} />
            </div>
            <AppIcon />
          </li>
          <li>
            In the app, open Incoming Webhooks. If Activate Incoming Webhooks shows Off, switch it on. Then press Add New Webhook and choose the channel. A private
            channel inside your workspace is best.
          </li>
          <li>Copy the webhook URL and paste it into an inbox below, then press Send test.</li>
        </ol>
        <p className="fx-hint">Already have a Slack app? Turn on Incoming Webhooks in it and add a webhook the same way.</p>
      </div>
    </Card>
  );
}
