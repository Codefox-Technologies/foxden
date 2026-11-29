"use client";
import { useEffect, useState } from "react";
import { formatDateTime, formatRelativeTime } from "@codefox/shared/format";
import { api, ApiError, errorMessage, write } from "@/lib/client/api";
import type { StaffWorkspace, WhatsAppConnectionView } from "@/lib/client/types";
import { Button, Card, FieldError, Select } from "@/packages/brand/react/controls";
import { Field, Fieldset } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { CopyField } from "@/packages/brand/react/copy";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Loading, SkeletonCard } from "@/packages/brand/react/Skeleton";
import { Alert } from "@/packages/brand/react/Notice";
import { toastError } from "@/packages/brand/react/Toaster";
import { ErrorNotice } from "../ErrorNotice";
import { SettingsScreen, StateChip, type ConnectorTone } from "./SettingsScreen";
import "./settings.css";

// Settings › WhatsApp. One Cloud API number per instance, routed to one inbox: the operator's
// own Meta app, its four credentials, the address and token they paste into Meta's dashboard, and what the window
// means for the people answering.
//
// Shaped like SlackSettings, with one card instead of three — there is nothing per-inbox to configure, because a
// number routes to exactly one inbox and that choice is part of connecting.

export function WhatsAppSettings({ workspace }: { workspace: StaffWorkspace }) {
  return (
    <SettingsScreen
      title="WhatsApp"
      description="Answer customers who write to your WhatsApp business number from the inbox, with the conversation and its history in one place."
      managedBy="manage WhatsApp"
      admin={workspace.user.role === "admin"}
    >
      <WhatsAppNumber userId={workspace.user.id} inboxes={workspace.inboxes} />
      <WindowCard />
    </SettingsScreen>
  );
}

type Credentials = { phoneNumberId: string; accessToken: string; appSecret: string; verifyToken: string; inboxId: string };

const EMPTY: Credentials = { phoneNumberId: "", accessToken: "", appSecret: "", verifyToken: "", inboxId: "" };

/** The word and the tone beside the card's title, which is what an operator scans for. */
function stateOf(view: WhatsAppConnectionView): { tone: ConnectorTone; word: string } {
  if (view.state === "active") return { tone: "success", word: "Connected" };
  if (view.state === "token_revoked") return { tone: "danger", word: "Token revoked" };
  if (view.state === "unreadable") return { tone: "danger", word: "Unreadable" };
  return { tone: "quiet", word: "Not connected" };
}

function WhatsAppNumber({ userId, inboxes }: { userId: string; inboxes: StaffWorkspace["inboxes"] }) {
  const headers = { "X-Communications-User": userId };
  const confirm = useConfirm();
  const [view, setView] = useState<WhatsAppConnectionView>();
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState<Credentials>({ ...EMPTY, inboxId: inboxes[0]?.id ?? "" });
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  useEffect(() => {
    let cancelled = false;
    api<WhatsAppConnectionView>("/whatsapp/connection", { headers })
      .then((data) => {
        if (cancelled) return;
        setLoadError("");
        setView(data);
      })
      .catch((err) => !cancelled && setLoadError(errorMessage(err)));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, reload]);
  if (loadError)
    return (
      <Card role="region" aria-label="WhatsApp number" title="WhatsApp number">
        <ErrorNotice retryLabel="Reload the WhatsApp number" onRetry={() => setReload((n) => n + 1)}>
          {loadError}
        </ErrorNotice>
      </Card>
    );
  // Bars rather than the word, as on the Slack screen: "Loading" there read exactly like "not connected".
  if (!view)
    return (
      <Loading label="Loading the WhatsApp number">
        <SkeletonCard lines={5} />
      </Loading>
    );
  const current = view;
  const connected = current.state !== null;
  const showForm = (!connected || replacing) && current.enabled;
  const complete = Boolean(form.phoneNumberId.trim() && form.accessToken.trim() && form.appSecret.trim() && form.verifyToken.trim() && form.inboxId);

  async function connect() {
    if (busy) return;
    setBusy(true);
    setError("");
    setSaved("");
    try {
      const next = await write<WhatsAppConnectionView>("/whatsapp/connection", {
        expectedRevision: current.revision,
        phoneNumberId: form.phoneNumberId.trim(),
        accessToken: form.accessToken.trim(),
        appSecret: form.appSecret.trim(),
        verifyToken: form.verifyToken.trim(),
        inboxId: form.inboxId,
      }, "PUT", headers);
      setForm({ ...EMPTY, inboxId: form.inboxId });
      setReplacing(false);
      setSaved(connected ? "Credentials replaced. Verify the callback URL in Meta again." : "Connected. Now paste the callback URL and your verify token into Meta.");
      setView(next);
    } catch (err) {
      const said = err instanceof ApiError && err.code === "whatsapp_connection_changed"
        ? "The WhatsApp connection changed elsewhere. Refresh this page to load it."
        : errorMessage(err);
      setError(said);
      toastError("Could not connect WhatsApp", said);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (busy) return;
    const ok = await confirm({
      title: "Disconnect WhatsApp?",
      message: "Culpeo deletes the access token, app secret and verify token and stops accepting webhooks from Meta. Replies waiting to go are cancelled. The conversations and their history stay in the inbox, and reconnecting the number continues them.",
      confirmLabel: "Disconnect",
    });
    if (!ok) return;
    setBusy(true);
    setError("");
    setSaved("");
    try {
      setView(await write<WhatsAppConnectionView>("/whatsapp/connection", { expectedRevision: current.revision }, "DELETE", headers));
      setSaved("Disconnected.");
    } catch (err) {
      setError(errorMessage(err));
      toastError("Could not disconnect WhatsApp", err);
    } finally {
      setBusy(false);
    }
  }

  const inboxName = inboxes.find((inbox) => inbox.id === current.inboxId)?.name;
  const state = stateOf(current);
  return (
    <Card role="region" aria-label="WhatsApp number"
      title="WhatsApp number"
      subtitle={connected ? `${current.displayNumber ?? "This number"}${current.verifiedName ? ` · ${current.verifiedName}` : ""}` : "Your own Meta app and your own business number."}
      actions={<StateChip tone={state.tone}>{state.word}</StateChip>}
    >
      <div className="settings-body">
        {!current.enabled && (
          <Alert tone="danger" size="sm" live="assertive">
            WhatsApp is turned off in this instance&apos;s environment (COMMUNICATIONS_CONNECTORS), so nothing can be connected here. An operator with
            access to the box adds <code>whatsapp</code> to that variable and restarts.
          </Alert>
        )}
        {!connected && current.enabled && (
          <p className="fx-hint">
            No number is connected. Culpeo sends and receives through your own Meta app and your own WhatsApp Business number, so the number stays
            yours and the conversation history stays here.
          </p>
        )}
        {current.state === "token_revoked" && (
          <Alert tone="danger" size="sm" live="assertive">
            Meta no longer accepts this access token ({current.lastError ?? "no code"}): it expired, was revoked, or lost the
            <code> whatsapp_business_messaging</code> permission. Replies already written are held and go out once a working token is pasted.
          </Alert>
        )}
        {current.state === "unreadable" && (
          <Alert tone="danger" size="sm" live="assertive">
            This server can&apos;t read the stored WhatsApp credentials. The instance&apos;s APP_SECRET changed, as it does on a restore to a new box.
            Paste all four again.
          </Alert>
        )}
        {current.state === "active" && current.lastError === "bad_signature" && (
          <Alert tone="danger" size="sm" live="assertive">
            Meta&apos;s webhook calls are failing the signature check, so nothing a customer writes is being accepted. The App Secret pasted here is not
            the one in Meta → App settings → Basic. Press Replace credentials and paste it again.
          </Alert>
        )}

        {connected && (
          <>
            <p className="fx-hint">
              Phone number id <code>{current.phoneNumberId}</code>
              {inboxName ? ` · messages land in ${inboxName}` : current.inboxId ? "" : " · no inbox, so nothing can be routed"}.
            </p>
            <ul className="settings-checklist" aria-label="WhatsApp checklist">
              <li data-done="true">Credentials accepted by Meta</li>
              <li data-done={String(!!current.verifiedAt)}>
                {current.verifiedAt
                  ? `Callback URL verified by Meta ${formatDateTime(current.verifiedAt)}`
                  : "Waiting: paste the callback URL and your verify token into Meta (WhatsApp → Configuration) and press Verify and save"}
              </li>
              <li data-done={String(!!current.lastEventAt)}>
                {current.lastEventAt ? `Events arriving · last ${formatRelativeTime(current.lastEventAt)}` : "Nothing has arrived from Meta yet"}
              </li>
              <li data-done={String(!!current.lastSendAt)}>
                {current.lastSendAt ? `Replies going out · last ${formatRelativeTime(current.lastSendAt)}` : "No reply has gone out yet"}
              </li>
            </ul>
            {/* What is stored, never any part of it: the token's own prefix is all the view
                carries, and the other two are a yes or a no. */}
            <div className="fx-secret">
              <p className="fx-hint">Stored encrypted, and never shown again.</p>
              <p className="fx-label-sm">
                Access token {current.accessToken.hint ? <code>{current.accessToken.hint}</code> : "not set"} · app secret{" "}
                {current.appSecret.set ? "set" : "missing"} · verify token {current.verifyToken.set ? "set" : "missing"}
              </p>
            </div>
          </>
        )}

        {/* Not a `Field`: the control is an input beside a button, and a label would point
            at whichever half took the id. */}
        <div className="fx-field">
          <span className="fx-label">Callback URL, for Meta&apos;s dashboard</span>
          <CopyField value={current.webhookUrl} label="Callback URL" action="Copy the callback URL" />
          <p className="fx-hint">
            Paste it in Meta under WhatsApp → Configuration → Webhook, with the verify token you chose below, then subscribe the{" "}
            <code>messages</code> field.
          </p>
        </div>

        {!connected && current.enabled && (
          <ol className="settings-steps">
            <li>
              In Meta Business, create (or open) the WhatsApp Business account that owns your number, and add the <strong>WhatsApp</strong> product to
              an app. Under WhatsApp → API Setup, note the <strong>Phone number ID</strong>: the long numeric id, not the number people dial.
            </li>
            <li>
              Create a <strong>System User</strong> with a permanent access token for that app, with the{" "}
              <code>whatsapp_business_messaging</code> and <code>whatsapp_business_management</code> permissions. The 24-hour token on the API Setup
              page works for a trial and then stops; a permanent one does not.
            </li>
            <li>Copy the <strong>App Secret</strong> from App settings → Basic. It is what proves a webhook really came from Meta.</li>
            <li>Choose a verify token of your own: any long random string. You type it here and into Meta&apos;s webhook setup; the two must match.</li>
            <li>Paste all four below, choose the inbox, and press Connect. Culpeo asks Meta about the number before it stores anything.</li>
          </ol>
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
          <Fieldset legend="The four credentials" disabled={busy}>
            <Field label="Phone number ID" hint="The long numeric id from WhatsApp → API Setup, not the number people dial.">
              <Input autoComplete="off" spellCheck={false} inputMode="numeric" placeholder="109876543210987" value={form.phoneNumberId} onChange={(e) => setForm({ ...form, phoneNumberId: e.target.value })} />
            </Field>
            <Field label="Access token">
              <Input type="password" autoComplete="off" spellCheck={false} placeholder="EAA…" value={form.accessToken} onChange={(e) => setForm({ ...form, accessToken: e.target.value })} />
            </Field>
            <Field label="App secret">
              <Input type="password" autoComplete="off" spellCheck={false} value={form.appSecret} onChange={(e) => setForm({ ...form, appSecret: e.target.value })} />
            </Field>
            <Field label="Verify token" hint="Keep your own copy: Meta asks for it when you set the webhook up.">
              <Input type="password" autoComplete="off" spellCheck={false} value={form.verifyToken} onChange={(e) => setForm({ ...form, verifyToken: e.target.value })} />
            </Field>
            <Field label="Messages land in">
              <Select value={form.inboxId} onChange={(e) => setForm({ ...form, inboxId: e.target.value })}>
                {inboxes.map((inbox) => (
                  <option key={inbox.id} value={inbox.id}>
                    {inbox.name}
                  </option>
                ))}
              </Select>
            </Field>
            <p className="fx-hint">
              Culpeo checks the token and the number with Meta, stores all four encrypted and never shows them again.
            </p>
          </Fieldset>
          <FieldError>{error}</FieldError>
          <div className="fx-page-actions">
            <Button variant="primary" loading={busy} loadingLabel="Checking with Meta…" disabled={!complete}>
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
              {current.enabled && (
                <Button type="button" disabled={busy} onClick={() => setReplacing(true)}>
                  {current.state === "active" ? "Replace credentials" : "Paste new credentials"}
                </Button>
              )}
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

// Meta's rule, in the words staff hear in the inbox. It is on this page because it is the one thing about WhatsApp
// that surprises a team used to email: an answer typed a day late cannot be sent at all.
function WindowCard() {
  return (
    <Card role="region" aria-label="The 24-hour window" title="The 24-hour window" subtitle="Meta's rule, in the words staff hear in the inbox.">
      <div className="settings-body">
        <p className="fx-hint">
          Meta only accepts a free-form reply within <strong>24 hours</strong> of the customer&apos;s last message to this number. Outside that
          window, the only thing Meta will carry is a message template it approved in advance.
        </p>
        <p className="fx-hint">
          <strong>This build has no approved templates</strong>, so outside the window there is nothing Culpeo can send. The inbox says so where the
          reply would be typed, and no reply is queued: a staff member hears it while they are still looking at the conversation, instead of
          discovering hours later that Meta refused it. The conversation reopens by itself the moment the customer writes again.
        </p>
        <p className="fx-hint">
          Culpeo stops a few minutes before the 24 hours are up, because the reply is sent a moment after it is typed, and a message accepted at
          23 h 59 m would be refused by the time it reached Meta.
        </p>
      </div>
    </Card>
  );
}
