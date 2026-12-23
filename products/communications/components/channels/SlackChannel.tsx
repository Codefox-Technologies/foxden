"use client";
import { useState } from "react";
import Link from "next/link";
import { formatDateTime } from "@codefox/shared/format";
import { ApiError, errorMessage, write } from "@/lib/client/api";
import type { SlackConnectionView, SlackInboxSettingsView } from "@/lib/client/types";
import { Button, Card, FieldError, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { CardPending, StateChip, updates, useSettings, type StateTone } from "./card";
import "../settings/settings.css";

// Where this channel's conversations go in Slack, how much of them leaves, and what a reply typed there does. The
// Slack app itself is the workspace's (`SlackApp.tsx`), connected once on the Channels page.

type Draft = Pick<SlackInboxSettingsView, "delivery" | "threadReplies" | "content" | "mention"> & { channel: string };

const draftOf = (view: SlackInboxSettingsView): Draft => ({
  delivery: view.delivery,
  channel: "",
  threadReplies: view.threadReplies,
  content: view.content,
  mention: view.mention,
});

const REPLIES: Record<Draft["threadReplies"], string> = {
  off: "Nothing typed in the thread reaches Culpeo or the visitor.",
  visitor: "A message in the thread goes to the visitor from whoever wrote it. Start it with “note:” to keep it internal.",
  note: "A message in the thread is kept as an internal note. Start it with “reply:” to send it to the visitor.",
};
const REPLIES_RULE = " A message that mentions someone is always a note, and the writer needs a Culpeo account with the same email address.";
const CONTENT: Record<Draft["content"], string> = {
  full: "The visitor's name and every message. Never their email address or attachments.",
  metadata: "Who has the conversation, why, and a link. Nothing anyone wrote, and no name.",
};

function stateOf(view: SlackInboxSettingsView, connection: SlackConnectionView): { tone: StateTone; word: string } {
  if (view.delivery !== "app") return { tone: "quiet", word: "Off" };
  if (connection.state === "not_connected") return { tone: "danger", word: "App not connected" };
  if (connection.state !== "active") return { tone: "danger", word: "App needs attention" };
  if (view.channel?.state === "missing") return { tone: "danger", word: "Can't post" };
  return view.channel?.state === "ok" ? { tone: "success", word: "On" } : { tone: "warning", word: "Not checked" };
}

export function SlackChannel({ inboxId, userId, onChange }: { inboxId: string; userId: string; onChange: () => void }) {
  const settings = useSettings<SlackInboxSettingsView>(`/inboxes/${inboxId}/slack`, userId);
  const connection = useSettings<SlackConnectionView>("/slack/connection", userId);
  if (!settings.data || !connection.data)
    return (
      <CardPending
        title="Slack"
        error={settings.error || connection.error}
        reload={() => {
          settings.reload();
          connection.reload();
        }}
      />
    );
  return <SlackForm view={settings.data} connection={connection.data} userId={userId} show={settings.setData} reload={settings.reload} onChange={onChange} />;
}

function SlackForm({ view, connection, userId, show, reload, onChange }: {
  view: SlackInboxSettingsView;
  connection: SlackConnectionView;
  userId: string;
  show: (view: SlackInboxSettingsView) => void;
  reload: () => void;
  onChange: () => void;
}) {
  const headers = { "X-Communications-User": userId };
  const [draft, setDraft] = useState(() => draftOf(view));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const live = connection.state === "active";
  const on = view.delivery === "app";
  const unproved = (of: SlackInboxSettingsView) => of.delivery === "app" && live && of.channel?.state !== "ok";
  const state = stateOf(view, connection);
  const channelName = view.channel?.label ? `#${view.channel.label}` : "the channel";

  // Saves, then proves Culpeo can post where the threads will open: a channel nobody checked posts nothing.
  async function run(save: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      let next = view;
      if (save) {
        const { channel, delivery, ...rest } = draft;
        next = await write<SlackInboxSettingsView>(
          `/inboxes/${view.inboxId}/slack`,
          { expectedRevision: view.revision, delivery, ...(delivery === "app" ? { ...rest, ...(channel.trim() ? { channel: channel.trim() } : {}) } : {}) },
          "PATCH",
          headers,
        );
        show(next);
        setDraft(draftOf(next));
      }
      const check = unproved(next);
      if (check) show(await write<SlackInboxSettingsView>(`/inboxes/${view.inboxId}/slack/check`, {}, "POST", headers));
      toast(check ? "Culpeo posted a line in the channel, so threads can open there." : "Slack settings saved.", { tone: "success" });
    } catch (failure) {
      const said = failure instanceof ApiError && failure.code === "slack_settings_changed" ? "Slack settings changed elsewhere. Refresh this page to load them." : errorMessage(failure);
      setError(said);
      toastError("Slack is not set up for this channel yet", said);
      // A refused check marks the channel missing: show it.
      reload();
    } finally {
      setBusy(false);
      onChange();
    }
  }

  return (
    <Card role="region" aria-label="Slack" title="Slack" subtitle="A thread in your team's Slack for each conversation that needs people." actions={<StateChip tone={state.tone}>{state.word}</StateChip>}>
      <form
        className="settings-body"
        onSubmit={(event) => {
          event.preventDefault();
          void run(true);
        }}
      >
        {view.webhookRetired && (
          <Alert tone="warning" size="sm">
            This channel used to post to Slack through an incoming webhook, which Culpeo no longer uses, so nothing is posted now. Connect
            your Slack app and choose a channel to have threads instead.
          </Alert>
        )}
        {!live && (
          <Alert tone={on ? "danger" : "info"} size="sm">
            {connection.state === "not_connected" ? "Your Slack app is not connected yet." : "Your Slack app needs new credentials."}{" "}
            <Link href="/channels#connections">Open the Slack app</Link>
          </Alert>
        )}
        {on && live && view.channel?.state === "missing" && (
          <Alert tone="danger" size="sm">
            {`Culpeo can't post in ${channelName}: it was archived or deleted, or the app was removed from it. ${updates(view.held)} held. Invite the app again, or paste another channel, then check it.`}
          </Alert>
        )}
        {on && live && view.channel?.state === "ok" && (
          <p className="fx-hint">
            Threads open in{" "}
            {view.channel.url ? (
              <a href={view.channel.url} target="_blank" rel="noreferrer">
                {channelName}
              </a>
            ) : (
              channelName
            )}
            {` · ${view.openThreads} open`}
            {view.waiting + view.held > 0 ? ` · ${updates(view.waiting + view.held)} not in Slack yet` : ""}
            {view.lastNoticeAt ? ` · last post ${formatDateTime(view.lastNoticeAt)}` : ""}
          </p>
        )}
        <fieldset className="fx-fieldset" disabled={busy}>
          <Field label="Post to Slack">
            <Select value={draft.delivery} onChange={(event) => set("delivery", event.target.value as Draft["delivery"])}>
              <option value="off">No</option>
              <option value="app" disabled={!live && !on}>
                When a conversation needs people
              </option>
            </Select>
          </Field>
          {draft.delivery === "app" && (
            <>
              <Field label="Channel link" hint="In Slack, open the channel's name, then Copy link. For a private channel, invite your Slack app there first.">
                <Input
                  autoComplete="off"
                  spellCheck={false}
                  required={!view.channel}
                  value={draft.channel}
                  placeholder={view.channel?.url ?? view.channel?.id ?? "https://your-workspace.slack.com/archives/C…"}
                  onChange={(event) => set("channel", event.target.value)}
                />
              </Field>
              <Field label="What leaves for Slack" hint={`${CONTENT[draft.content]} Everyone in the channel sees it.`}>
                <Select value={draft.content} onChange={(event) => set("content", event.target.value as Draft["content"])}>
                  <option value="full">The conversation</option>
                  <option value="metadata">Only that there is one</option>
                </Select>
              </Field>
              <Field label="Who is notified">
                <Select value={draft.mention} onChange={(event) => set("mention", event.target.value as Draft["mention"])}>
                  <option value="none">Nobody</option>
                  <option value="here">Everyone active in the channel (@here)</option>
                </Select>
              </Field>
              <Field label="Replies in the thread" hint={`${REPLIES[draft.threadReplies]}${draft.threadReplies === "off" ? "" : REPLIES_RULE}`}>
                <Select value={draft.threadReplies} onChange={(event) => set("threadReplies", event.target.value as Draft["threadReplies"])}>
                  <option value="off">Stay in Slack</option>
                  <option value="visitor">Go to the visitor</option>
                  <option value="note">Become internal notes</option>
                </Select>
              </Field>
            </>
          )}
        </fieldset>
        <FieldError>{error}</FieldError>
        <div className="fx-page-actions">
          <Button variant="primary" loading={busy} loadingLabel="Saving…">
            Save Slack
          </Button>
          {unproved(view) && (
            <Button type="button" disabled={busy} onClick={() => void run(false)}>
              Check the channel
            </Button>
          )}
        </div>
      </form>
    </Card>
  );
}
