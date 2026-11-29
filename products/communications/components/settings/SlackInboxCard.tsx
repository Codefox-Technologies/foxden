"use client";
import { useEffect, useRef, useState } from "react";
import { formatDateTime } from "@codefox/shared/format";
import { api, ApiError, errorMessage, write } from "@/lib/client/api";
import type { SlackConnectionView, SlackInboxSettingsView, SlackMember, SlackUserGroup } from "@/lib/client/types";
import { slackErrorWords } from "@/lib/slack/words";
import { Button, Card, FieldError, Select } from "@/packages/brand/react/controls";
import { Field, Fieldset } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Loading, Skeleton, SkeletonCard } from "@/packages/brand/react/Skeleton";
import { Alert } from "@/packages/brand/react/Notice";
import { toastError } from "@/packages/brand/react/Toaster";
import { ErrorNotice } from "../ErrorNotice";
import { StateChip, type ConnectorTone } from "./SettingsScreen";
import { updates } from "./SlackDeliveryQueue";
import "./settings.css";

/**
 * One inbox's Slack card: where its conversations go, how much of them leaves, and who is
 * mentioned when people are needed.
 *
 * Lifted out of `SlackSettings.tsx`, which was 1018 lines holding four unrelated screens'
 * worth of state. Nothing was abstracted on the way — this is the section that was
 * already here, with the suite's card, fields and status word instead of Culpeo's copies
 * of them.
 */

type Draft = {
  delivery: SlackInboxSettingsView["delivery"];
  webhookUrl: string;
  channel: string;
  channelLabel: string;
  openThreadsFor: SlackInboxSettingsView["openThreadsFor"];
  threadReplies: SlackInboxSettingsView["threadReplies"];
  content: SlackInboxSettingsView["content"];
  mention: SlackInboxSettingsView["mention"];
  mentionGroupId: string;
  mentionGroupLabel: string;
  mentionUserId: string;
  mentionUserLabel: string;
};

function draftOf(view: SlackInboxSettingsView): Draft {
  return {
    delivery: view.delivery, webhookUrl: "", channel: "", channelLabel: view.channel?.label ?? "", openThreadsFor: view.openThreadsFor,
    threadReplies: view.threadReplies,
    content: view.content, mention: view.mention, mentionGroupId: view.mentionGroupId ?? "", mentionGroupLabel: view.mentionGroupLabel ?? "",
    mentionUserId: view.mentionUserId ?? "", mentionUserLabel: view.mentionUserLabel ?? "",
  };
}

const TEST_POLLS = 60;

export function SlackInboxCard({ inboxId, name, userId, connection, onChange }: { inboxId: string; name: string; userId: string; connection: SlackConnectionView | undefined; onChange: () => void }) {
  const headers = { "X-Communications-User": userId };
  const [view, setView] = useState<SlackInboxSettingsView>();
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const polls = useRef(0);
  const load = () =>
    api<SlackInboxSettingsView>(`/inboxes/${inboxId}/slack`, { headers }).then((data) => {
      setView(data);
      return data;
    });
  useEffect(() => {
    let cancelled = false;
    load()
      .then((data) => {
        if (cancelled) return;
        setLoadError("");
        setDraft(draftOf(data));
      })
      .catch((err) => !cancelled && setLoadError(errorMessage(err)));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inboxId, userId, reload]);
  // The worker posts a test within a second or two; until it has, the card asks again once a second.
  const testState = view?.lastTest?.state;
  useEffect(() => {
    if (testState !== "pending" && testState !== "sending") return;
    if (polls.current >= TEST_POLLS) return;
    const timer = setTimeout(() => {
      polls.current++;
      void load().then((data) => {
        if (data.lastTest?.state !== "pending" && data.lastTest?.state !== "sending") onChange();
        // A failed read ends the asking, which would leave "Sending a test notice…" up for good.
      }).catch((err) => toastError(`${name}: the test notice could not be checked.`, err));
    }, 1_000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testState, view]);
  if (loadError)
    return (
      <Card role="region" aria-label={name} title={name}>
        <ErrorNotice retryLabel={`Reload ${name}`} onRetry={() => setReload((n) => n + 1)}>
          {loadError}
        </ErrorNotice>
      </Card>
    );
  if (!view || !draft)
    return (
      <Loading label={`Loading ${name}`}>
        <SkeletonCard lines={5} />
      </Loading>
    );
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft({ ...draft, [key]: value });
    setSaved("");
    setError("");
  };
  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    setSaved("");
    try {
      const app = draft.delivery === "app";
      const next = await write<SlackInboxSettingsView>(
        `/inboxes/${inboxId}/slack`,
        {
          expectedRevision: view!.revision,
          delivery: draft.delivery,
          ...(draft.delivery === "webhook" && draft.webhookUrl.trim() ? { webhookUrl: draft.webhookUrl.trim() } : {}),
          ...(app && draft.channel.trim() ? { channel: draft.channel.trim() } : {}),
          ...(app ? { channelLabel: draft.channelLabel.trim() || null, openThreadsFor: draft.openThreadsFor, threadReplies: draft.threadReplies } : {}),
          ...(draft.delivery !== "off"
            ? {
                content: draft.content,
                mention: draft.mention,
                mentionGroupId: draft.mention === "group" ? draft.mentionGroupId.trim() || null : null,
                mentionUserId: draft.mention === "person" ? draft.mentionUserId.trim() || null : null,
                ...(app ? { mentionGroupLabel: draft.mention === "group" ? draft.mentionGroupLabel.trim() || null : null, mentionUserLabel: draft.mention === "person" ? draft.mentionUserLabel.trim() || null : null } : {}),
              }
            : {}),
        },
        "PATCH",
        headers,
      );
      setView(next);
      setDraft(draftOf(next));
      setSaved("Saved.");
      onChange();
    } catch (err) {
      const said = err instanceof ApiError && err.code === "slack_settings_changed" ? "Slack settings changed elsewhere. Refresh this page to load the latest values." : errorMessage(err);
      setError(said);
      toastError("Could not save Slack settings", said);
    } finally {
      setBusy(false);
    }
  }
  async function check() {
    if (busy) return;
    setBusy(true);
    setError("");
    setSaved("");
    try {
      polls.current = 0;
      const next = await write<SlackInboxSettingsView>(`/inboxes/${inboxId}/slack/check`, {}, "POST", headers);
      setView(next);
      if (next.delivery === "app") {
        setDraft({ ...draft!, channelLabel: next.channel?.label ?? draft!.channelLabel });
        setSaved("Check posted a notice in the channel.");
        onChange();
      }
    } catch (err) {
      setError(errorMessage(err));
      toastError("Check failed", err);
      // A refused Check marks the channel missing: show it.
      await load().catch(() => undefined);
      onChange();
    } finally {
      setBusy(false);
    }
  }
  const on = view.delivery === "webhook";
  const app = view.delivery === "app";
  const broken = on && (view.webhookState === "rejected" || view.webhookState === "unreadable");
  const appConnected = connection?.state === "active";
  const channelBad = app && (view.channel?.state === "missing" || (connection !== undefined && connection.state !== "active"));
  // The chip names the webhook's state, which only a post Slack accepted turns to ok; what reached Slack, and when,
  // is said in words below it (the status line and the test line), never as something still in progress.
  const word = app
    ? connection?.state === "not_connected" ? "App not connected" : connection && connection.state !== "active" ? "App needs attention" : view.channel?.state === "missing" ? "Channel missing" : view.channel?.state === "ok" ? "Channel works" : "Not checked yet"
    : !on ? "Off" : broken ? (view.webhookState === "rejected" ? "Webhook rejected" : "Paste the URL again") : view.webhookState === "ok" ? "Webhook works" : "Not tested yet";
  const tone: ConnectorTone = broken || channelBad ? "danger" : (on && view.webhookState === "ok") || (app && view.channel?.state === "ok" && appConnected) ? "success" : "quiet";
  const notices = (n: number) => `${n} ${n === 1 ? "notice is" : "notices are"}`;
  // A notice sent before a new URL was pasted proves nothing about it, so the time shows only while the webhook is ok.
  const lastNotice = view.webhookState === "ok" && view.lastNoticeAt ? ` · last notice reached Slack ${formatDateTime(view.lastNoticeAt)}` : "";
  const channelName = view.channel ? (view.channel.label ? `#${view.channel.label}` : "the channel") : "";
  const sees = "Everyone in this channel sees what you choose below, whether or not they have a Culpeo account.";
  return (
    <Card role="region" aria-label={name} title={name} actions={<StateChip tone={tone}>{word}</StateChip>}>
      <div className="settings-body">
        {app ? (
          connection?.state === "not_connected" ? (
            <Alert tone="danger" size="sm" live="assertive">Connect a Slack app above: threads are posted by your own Slack app.</Alert>
          ) : view.channel?.state === "missing" ? (
            <Alert tone="danger" size="sm" live="assertive">
              Culpeo can&apos;t post to this channel: it was archived or deleted, or the app was removed from it. {updates(view.held)} held. Invite the app again or
              choose another channel, then press Check.
            </Alert>
          ) : view.channel?.state === "ok" ? (
            <p className="fx-hint">
              Threads go to {view.channel.url ? <a href={view.channel.url} target="_blank" rel="noreferrer">{channelName}</a> : channelName} · {view.openThreads}{" "}
              {view.openThreads === 1 ? "open thread" : "open threads"} · {view.waiting + view.held ? `${view.waiting + view.held} waiting` : "up to date"}. {sees}
            </p>
          ) : (
            <p className="fx-hint">
              Press Check. Culpeo joins a public channel (for a private one, run /invite with your Slack app&apos;s name there first) and posts a one-line notice.
            </p>
          )
        ) : !on ? (
          <p className="fx-hint">Off. Conversations in this inbox stay in Culpeo.</p>
        ) : view.webhookState === "rejected" ? (
          <Alert tone="danger" size="sm" live="assertive">
            Slack rejected this webhook: it was removed, revoked or its channel archived. {notices(view.held)} held. Paste a new webhook URL.
          </Alert>
        ) : view.webhookState === "unreadable" ? (
          <Alert tone="danger" size="sm" live="assertive">
            This server can&apos;t read the stored webhook URL. The instance&apos;s APP_SECRET changed, as it does on a restore to a new box. Paste it again; {notices(view.held)} held until you do.
          </Alert>
        ) : (
          <p className="fx-hint">
            Notices go to the webhook&apos;s channel{lastNotice} · {view.waiting ? `${view.waiting} waiting` : "up to date"}. Everyone in that channel sees what you choose
            below, whether or not they have a Culpeo account.
          </p>
        )}
        {/* The mention is its own axis: the channel can be fine and the group gone. Measured —
            Slack answers ok to a mention of a group that does not exist and notifies nobody — so the worker posts
            `@here` instead, and this is where an operator finds out it did (lib/slack/mention.ts). */}
        {view.delivery !== "off" && view.mention === "group" && view.mentionFellBackAt && (
          <Alert tone="danger" size="sm" live="assertive">
            {view.mentionGroupLabel ? `The user group ${view.mentionGroupLabel} isn't` : "The chosen user group isn't"} in this workspace, and Slack accepts a
            mention of a group that doesn&apos;t exist without notifying anyone. Notices here have mentioned @here instead
            since {formatDateTime(view.mentionFellBackAt)}. Pick a group that exists, or choose another mention.
          </Alert>
        )}
      </div>
      <form
        className="settings-body"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Fieldset legend="Where it goes" disabled={busy}>
          <Field label="Slack delivery">
            <Select value={draft.delivery} onChange={(e) => set("delivery", e.target.value as Draft["delivery"])}>
              <option value="off">Off</option>
              <option value="app">Slack app thread (a thread per conversation)</option>
              <option value="webhook">Incoming webhook (notifications only)</option>
            </Select>
          </Field>
          {draft.delivery === "app" && (
            <>
              <Field
                label="Channel link"
                hint={
                  <>
                    In Slack, open the channel&apos;s name, then Copy link. A private channel inside your workspace is best.
                    {view.channel ? " Paste a new link to move new threads; open threads stay where they are." : ""}
                  </>
                }
              >
                <Input
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.channel}
                  placeholder={view.channel?.url ?? view.channel?.id ?? "https://your-workspace.slack.com/archives/C…"}
                  onChange={(e) => set("channel", e.target.value)}
                />
              </Field>
              <Field label="Channel name" hint="Optional, and only for this page.">
                <Input maxLength={80} value={draft.channelLabel} placeholder="culpeo-website" onChange={(e) => set("channelLabel", e.target.value)} />
              </Field>
              <Field
                label="Open a thread for"
                hint={
                  draft.openThreadsFor === "needs_people"
                    ? "A thread opens when the agent hands a conversation to people, when one starts with people answering, or when the visitor reopens a resolved one."
                    : "A thread opens for every new conversation; the mention is used only when people are needed."
                }
              >
                <Select value={draft.openThreadsFor} onChange={(e) => set("openThreadsFor", e.target.value as Draft["openThreadsFor"])}>
                  <option value="needs_people">Conversations that need people</option>
                  <option value="every_conversation">Every new conversation</option>
                </Select>
              </Field>
              <Field
                label="Replying from the thread"
                hint={
                  <>
                    {draft.threadReplies === "off"
                      ? "Nothing typed in the thread reaches the visitor or Culpeo. Staff answer in Culpeo."
                      : draft.threadReplies === "visitor"
                        ? "A message in the thread is sent to the visitor as the staff member who wrote it, and starting it with “note:” keeps it internal instead."
                        : "A message in the thread is kept as an internal note, and only one starting with “reply:” is sent to the visitor."}
                    {draft.threadReplies !== "off"
                      ? " A message mentioning anybody is always kept as a note, files are never sent, and a staff member needs a Culpeo account with access to this inbox using the same email address as their Slack account."
                      : ""}
                  </>
                }
              >
                <Select value={draft.threadReplies} onChange={(e) => set("threadReplies", e.target.value as Draft["threadReplies"])}>
                  <option value="off">Off: the thread is read-only</option>
                  <option value="visitor">On: a message goes to the visitor</option>
                  <option value="note">On: a message is kept as an internal note</option>
                </Select>
              </Field>
            </>
          )}
          {draft.delivery === "webhook" && (
            <Field
              label="Webhook URL"
              hint={
                view.webhookUrl.set
                  ? "A webhook URL is stored, encrypted. Culpeo never shows it again; paste a new one to replace it."
                  : "In your Slack app: Incoming Webhooks › Add New Webhook to Workspace › Copy. Culpeo stores it encrypted and never shows it again."
              }
            >
              <Input
                autoComplete="off"
                spellCheck={false}
                value={draft.webhookUrl}
                placeholder={view.webhookUrl.hint ?? "https://hooks.slack.com/services/…"}
                onChange={(e) => set("webhookUrl", e.target.value)}
              />
            </Field>
          )}
        </Fieldset>
        {draft.delivery !== "off" && (
          <Fieldset legend="What leaves, and who hears about it" disabled={busy}>
            <Field
              label="What leaves for Slack"
              hint={
                <>
                  {draft.delivery === "app"
                    ? draft.content === "full"
                      ? "The card carries the visitor's name and the message that needs an answer, and the thread mirrors the conversation: visitor messages, agent replies, staff replies and notes, handoffs and resolution."
                      : draft.content === "summary"
                        ? "The card carries the visitor's name and the agent's own internal summary of the conversation, written when the thread opens and at each handoff. Nothing the visitor wrote leaves, and no message is mirrored."
                        : "The card carries the inbox, who holds it, the reason, times, counts, a short reference and a link. Nothing anyone wrote leaves, and no message is mirrored."
                    : draft.content === "full"
                      ? "Each notice carries the visitor's name, the message that needs an answer, the inbox, the reason, the time and a link to the conversation."
                      : "Each notice carries the inbox, the reason, the time, a short reference and a link to the conversation. Nothing the visitor wrote leaves."}{" "}
                  Never their email address or attachments.
                </>
              }
            >
              <Select value={draft.content} onChange={(e) => set("content", e.target.value as Draft["content"])}>
                <option value="full">Full text: the visitor&apos;s name and message</option>
                {/* Slice 5: a card only, and only with assistance configured — the server refuses it otherwise. */}
                {draft.delivery === "app" && <option value="summary">Summary: the visitor&apos;s name and the agent&apos;s summary</option>}
                <option value="metadata">Metadata only: no name, nothing the visitor wrote</option>
              </Select>
            </Field>
            <Field label="Mention when people are needed">
              <Select value={draft.mention} onChange={(e) => set("mention", e.target.value as Draft["mention"])}>
                <option value="none">Nobody</option>
                <option value="here">@here</option>
                <option value="group">A user group</option>
                <option value="person">One person</option>
              </Select>
            </Field>
            {draft.mention === "group" && (draft.delivery === "app" && appConnected ? (
              <GroupPicker userId={userId} draft={draft} onPick={(id, label) => { setDraft({ ...draft, mentionGroupId: id, mentionGroupLabel: label }); setSaved(""); setError(""); }} />
            ) : (
              <GroupIdField draft={draft} set={set} />
            ))}
            {draft.mention === "person" && (draft.delivery === "app" && appConnected ? (
              <PersonPicker userId={userId} draft={draft} onPick={(id, label) => { setDraft({ ...draft, mentionUserId: id, mentionUserLabel: label }); setSaved(""); setError(""); }} />
            ) : (
              <PersonIdField draft={draft} set={set} />
            ))}
          </Fieldset>
        )}
        <FieldError>{error}</FieldError>
        {saved && (
          <p role="status" className="fx-hint">
            {saved}
          </p>
        )}
        <TestLine view={view} />
        <div className="fx-page-actions">
          <Button variant="primary" loading={busy} loadingLabel="Saving…">
            Save Slack settings
          </Button>
          {on && view.webhookUrl.set && (
            <Button type="button" disabled={busy || testState === "pending" || testState === "sending"} onClick={() => void check()}>
              Send test
            </Button>
          )}
          {app && view.channel && appConnected && (
            <Button type="button" disabled={busy} onClick={() => void check()}>
              Check
            </Button>
          )}
        </div>
      </form>
    </Card>
  );
}

function GroupIdField({ draft, set }: { draft: Draft; set: <K extends keyof Draft>(key: K, value: Draft[K]) => void }) {
  return (
    <Field label="User group ID" hint="In Slack, open the user group, then More › Copy group ID. It starts with S.">
      <Input maxLength={40} value={draft.mentionGroupId} placeholder="S0123ABCD" spellCheck={false} onChange={(e) => set("mentionGroupId", e.target.value)} />
    </Field>
  );
}

function PersonIdField({ draft, set }: { draft: Draft; set: <K extends keyof Draft>(key: K, value: Draft[K]) => void }) {
  return (
    <Field label="Slack member ID" hint="In Slack, open the person's profile, then the three dots › Copy member ID. It starts with U.">
      <Input maxLength={40} value={draft.mentionUserId} placeholder="U0123ABCD" spellCheck={false} onChange={(e) => set("mentionUserId", e.target.value)} />
    </Field>
  );
}

/**
 * The people in the workspace, from the connected app.
 *
 * Unlike the group picker this one can always be right: a member ID resolves, where a group ID that names nothing
 * is accepted by Slack and notifies nobody. So the empty case here means something different — a workspace with no
 * people in it is not a thing, and an empty list is a failure to read rather than an absence to work around.
 */
function PersonPicker({ userId, draft, onPick }: { userId: string; draft: Draft; onPick: (id: string, label: string) => void }) {
  const [people, setPeople] = useState<{ members: SlackMember[]; missingScope: boolean } | null>(null);
  const [failed, setFailed] = useState("");
  useEffect(() => {
    let cancelled = false;
    api<{ members: SlackMember[]; missingScope: boolean }>("/slack/users", { headers: { "X-Communications-User": userId } })
      .then((data) => !cancelled && setPeople(data))
      .catch((err) => !cancelled && setFailed(errorMessage(err)));
    return () => {
      cancelled = true;
    };
  }, [userId]);
  const paste = <PersonIdField draft={draft} set={(_key, value) => onPick(String(value), "")} />;
  if (failed) return <>{paste}<p className="fx-hint">Culpeo couldn&apos;t list the workspace&apos;s people: {failed}</p></>;
  if (!people) return <Loading label="Loading people"><Skeleton height={36} /></Loading>;
  if (people.missingScope) return <>{paste}<p className="fx-hint">The app was installed without permission to list people (users:read), so paste the member&apos;s ID.</p></>;
  if (!people.members.length) return <>{paste}<p className="fx-hint">Slack returned no people for this workspace, which is unexpected. Paste the member&apos;s ID instead.</p></>;
  const label = (member: SlackMember) => (member.handle ? `${member.name} (@${member.handle})` : member.name);
  return (
    <Field label="Person" hint="They are mentioned on the card when a conversation needs people, and not on its updates.">
      <Select value={draft.mentionUserId} onChange={(e) => {
        const member = people.members.find((m) => m.id === e.target.value);
        onPick(e.target.value, member ? label(member) : "");
      }}>
        <option value="">Choose a person</option>
        {people.members.map((member) => (
          <option key={member.id} value={member.id}>
            {label(member)}
          </option>
        ))}
      </Select>
    </Field>
  );
}

// The workspace's user groups, from the connected app. Without the optional usergroups:read scope, the ID is pasted.
function GroupPicker({ userId, draft, onPick }: { userId: string; draft: Draft; onPick: (id: string, label: string) => void }) {
  const [groups, setGroups] = useState<{ groups: SlackUserGroup[]; missingScope: boolean } | null>(null);
  const [failed, setFailed] = useState("");
  useEffect(() => {
    let cancelled = false;
    api<{ groups: SlackUserGroup[]; missingScope: boolean }>("/slack/usergroups", { headers: { "X-Communications-User": userId } })
      .then((data) => !cancelled && setGroups(data))
      .catch((err) => !cancelled && setFailed(errorMessage(err)));
    return () => {
      cancelled = true;
    };
  }, [userId]);
  const paste = (
    <Field label="User group ID" hint="In Slack, open the user group, then More › Copy group ID. It starts with S.">
      <Input maxLength={40} value={draft.mentionGroupId} placeholder="S0123ABCD" spellCheck={false} onChange={(e) => onPick(e.target.value, "")} />
    </Field>
  );
  if (failed) return <>{paste}<p className="fx-hint">Culpeo couldn&apos;t list the workspace&apos;s groups: {failed}</p></>;
  if (!groups) return <Loading label="Loading user groups"><Skeleton height={36} /></Loading>;
  if (groups.missingScope) return <>{paste}<p className="fx-hint">The app was installed without permission to list user groups (usergroups:read), so paste the group&apos;s ID.</p></>;
  // No groups, and Culpeo could ask: so there is nothing worth pasting, and offering the field is a trap. Measured
  // Slack accepts a mention of a group that does not exist with ok and notifies nobody, and the
  // ID passes the format check, so a pasted one fails silently in every direction. The paste field stays for the
  // two cases where Culpeo genuinely does not know — no scope, or the listing failed.
  if (!groups.groups.length)
    return (
      <p className="fx-hint">
        This workspace has no user groups, so there is nothing to mention: Slack accepts a mention of a group that
        does not exist and notifies no one. Create a group in Slack (People &rsaquo; User groups) and reopen this
        page to pick it, or choose another mention.
      </p>
    );
  const label = (group: SlackUserGroup) => (group.handle ? `@${group.handle} (${group.name})` : group.name);
  return (
    <Field label="User group">
      <Select value={draft.mentionGroupId} onChange={(e) => {
        const group = groups.groups.find((g) => g.id === e.target.value);
        onPick(e.target.value, group ? label(group) : "");
      }}>
        <option value="">Choose a group</option>
        {groups.groups.map((group) => (
          <option key={group.id} value={group.id}>
            {label(group)}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function TestLine({ view }: { view: SlackInboxSettingsView }) {
  const test = view.lastTest;
  if (!test || view.delivery !== "webhook") return null;
  const at = formatDateTime(test.sentAt ?? test.createdAt);
  if (test.state === "pending" || test.state === "sending") return <p className="fx-hint" role="status">Sending a test notice…</p>;
  // A test Slack took before a new URL was pasted (or before Slack later rejected the webhook) says nothing about now.
  if (test.state === "sent") return view.webhookState === "ok" ? <p className="fx-hint" role="status">Test reached Slack {at}. Check the channel.</p> : null;
  return (
    <Alert tone="danger" size="sm">
      The test notice wasn&apos;t sent: {slackErrorWords(test.error) || "Slack didn't take it"}.
    </Alert>
  );
}
