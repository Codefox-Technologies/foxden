"use client";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { formatRelativeTime } from "@codefox/shared/format";
import { errorMessage, write } from "@/lib/client/api";
import { usePoll } from "@/lib/client/poll";
import type { ChannelsOverview, ChannelView, StaffWorkspace, WhatsAppLine } from "@/lib/client/types";
import { Dialog, DialogContent, DialogFooter, DialogTitle, DialogDescription } from "@/packages/brand/react/Dialog";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { ToolbarBand, Count } from "@/packages/brand/react/ToolbarBand";
import { Table, THead, TBody, Tr, Th, Td, IdentCell, TableEmpty } from "@/packages/brand/react/Table";
import { Field } from "@/packages/brand/react/Form";
import { Input, SearchInput } from "@/packages/brand/react/inputs";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Alert } from "@/packages/brand/react/Notice";
import { Icon } from "@/packages/brand/react/icons";
import { Segmented } from "@/packages/brand/react/Filter";
import { RowActions } from "@/packages/brand/react/RowActions";
import { copyText } from "@/packages/brand/react/copy";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { AppShell } from "../AppShell";
import { WorkspaceGate } from "../WorkspaceGate";
import { ErrorNotice } from "../ErrorNotice";
import "./channels.css";

/**
 * Chat channels: the inboxes this instance answers, the address to send people
 * to for each one, and what an operator does with a channel after it exists.
 *
 * Until this screen existed an inbox could only be made by running
 * `scripts/create-inbox.ts` on the server, and the hosted `/chat/<slug>` page
 * had no address written down anywhere in the product — an operator had to know
 * the convention. Both are the same gap from the outside: nothing in Culpeo
 * told you how a person reaches you.
 *
 * Managing one came next, and is the other half of the same loop: a channel
 * you can create and never rename, never close and never measure is a one-way
 * door. The three levers are rename, close/reopen, and the conversation count
 * that says whether an address is being used at all. There is no delete,
 * because every conversation that arrived through a channel cascades from its
 * row.
 *
 * It was a Settings tab until today. Two things were wrong with that. Settings
 * is admin-only in the rail, so a member could not look up the address they
 * were being asked to share; and a screen that answers "where do customers
 * reach us" is not configuration, it is the product. It is its own destination
 * now, and the write actions are the only part that stays admin-only.
 *
 * Every medium a channel is reached by is on its row, and so is who answers it: the web address every inbox has,
 * the WhatsApp number routed to it, the Slack channel it mirrors into, and the AI agent's mode — read from
 * `GET /api/channels` (`lib/domain/channels.ts`) and refreshed while the page is open, so a number that starts
 * failing or an agent that is suspended shows here without anyone opening Settings. A WhatsApp number or Slack
 * workspace that is connected but routes to no inbox is said above the table, so nothing running is hidden.
 * Configuration stays in Settings; an administrator gets a link to it from the line.
 *
 * The frame is the den canon's **collection** composition (§4.1): a head band
 * holding the page head and the scope line, then the working surface, which
 * owns the fold. The search, the filter and the count live on the library's
 * `ToolbarBand` inside the table, so the band and the table's header row wear
 * the same panel — the whisper of calafate canon §7.4 asks for.
 */
export function ChannelsWorkspace() {
  return <WorkspaceGate>{(workspace) => <ChannelsPage workspace={workspace} />}</WorkspaceGate>;
}

type Inbox = StaffWorkspace["inboxes"][number];
type Shown = "all" | "open" | "closed";

const byName = (a: Inbox, b: Inbox) => a.name.localeCompare(b.name);

function ChannelsPage({ workspace }: { workspace: StaffWorkspace }) {
  const [inboxes, setInboxes] = useState<Inbox[]>([...workspace.inboxes].sort(byName));
  const [shown, setShown] = useState<Shown>("all");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const admin = workspace.user.role === "admin";
  // The media and the agent, by inbox. The rows themselves come from the workspace so the page draws at once;
  // this fills them in, and a row it has not reached yet (one just added) simply shows its web address.
  const channels = usePoll<ChannelsOverview>("/channels", refresh, {}, 30_000);
  const media = useMemo(
    () => new Map((channels.data?.inboxes ?? []).map((one) => [one.id, one])),
    [channels.data],
  );

  const open = inboxes.filter((one) => !one.retiredAt).length;
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return inboxes.filter((one) => {
      if (shown === "open" && one.retiredAt) return false;
      if (shown === "closed" && !one.retiredAt) return false;
      return !needle || one.name.toLowerCase().includes(needle) || one.slug.includes(needle);
    });
  }, [inboxes, shown, query]);

  const addButton = admin ? (
    <Button type="button" variant="primary" onClick={() => setAdding(true)}>
      <Icon name="plus" />
      Add channel
    </Button>
  ) : null;

  return (
    <AppShell workspace={workspace}>
      <div className="page-scroll">
        <HeadBand>
          <PageHeader
            title="Channels"
            description={`Each channel is an inbox with its own address. Send people to that address from a contact page, an email signature or a QR code, and the conversations they start arrive in that inbox for your team to answer. ${workspace.connectors.includes("whatsapp") ? "A WhatsApp number can route to one, a Slack channel can mirror it" : "A Slack channel can mirror it"}, and its agent can answer for you.`}
            actions={addButton}
          />
          <ScopeLine icon={<Icon name="messages-square" />} scope={`All ${inboxes.length} ${inboxes.length === 1 ? "channel" : "channels"}`}>
            {`in this workspace · ${open} open, ${inboxes.length - open} closed · an open address is public, a closed one takes no new conversations`}
          </ScopeLine>
        </HeadBand>
        <div className="page">
          {/* The rows are the workspace's, so they draw either way; what a failed first read leaves out is
              each channel's media and agent, and that has to be said rather than left blank. */}
          {!!channels.error && !channels.data && (
            <ErrorNotice retryLabel="Reload channels" onRetry={() => setRefresh((n) => n + 1)}>
              {`How each channel is reached could not be loaded. ${errorMessage(channels.error)}`}
            </ErrorNotice>
          )}
          {channels.data && <Unrouted unrouted={channels.data.unrouted} admin={admin} />}
          {inboxes.length === 0 ? (
            <EmptyState
              icon={(props) => <Icon name="messages-square" {...props} />}
              title="No channels yet"
              hint={
                admin
                  ? "The first one you add gets its own address straight away."
                  : "Someone who can manage Culpeo adds the first channel. Its address is what you send customers."
              }
              action={addButton}
            />
          ) : (
            <ChannelTable
              inboxes={visible}
              media={media}
              userId={workspace.user.id}
              admin={admin}
              toolbar={
                /* Worth a filter row from two channels up: an instance that has
                   closed a few keeps them, so "all" is rarely what you want. */
                <ToolbarBand label="Find channels">
                  <SearchInput
                    aria-label="Search channels"
                    placeholder="Search by name or address"
                    value={query}
                    onValueChange={setQuery}
                  />
                  <Segmented
                    label="Show"
                    value={shown}
                    onValueChange={(next) => setShown(next as Shown)}
                    options={[
                      { value: "all", label: "All", hint: inboxes.length },
                      { value: "open", label: "Open", hint: open },
                      { value: "closed", label: "Closed", hint: inboxes.length - open },
                    ]}
                  />
                  <p className="fx-toolbar-note" role="status">
                    <Count>{visible.length}</Count> of {inboxes.length} shown
                  </p>
                </ToolbarBand>
              }
              onChanged={(inbox) => {
                setInboxes((all) => all.map((one) => (one.id === inbox.id ? inbox : one)).sort(byName));
                setRefresh((n) => n + 1);
              }}
            />
          )}
          {adding && (
            <NewChannel
              userId={workspace.user.id}
              onClose={() => setAdding(false)}
              onCreated={(inbox) => {
                setInboxes((all) => [...all, inbox].sort(byName));
                setRefresh((n) => n + 1);
                setAdding(false);
                toast(`${inbox.name} is open at ${inbox.chatUrl}`, { tone: "success" });
              }}
            />
          )}
        </div>
      </div>
    </AppShell>
  );
}

function ChannelTable({
  inboxes,
  media,
  userId,
  admin,
  toolbar,
  onChanged,
}: {
  inboxes: Inbox[];
  media: Map<string, ChannelView>;
  userId: string;
  admin: boolean;
  toolbar: React.ReactNode;
  onChanged: (inbox: Inbox) => void;
}) {
  const [busyId, setBusyId] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);

  async function patch(inbox: Inbox, body: { name?: string; retired?: boolean }) {
    setBusyId(inbox.id);
    try {
      const changed = await write<Inbox>(`/inboxes/${inbox.id}`, body, "PATCH", { "X-Communications-User": userId });
      onChanged(changed);
      setRenaming(null);
      toast(
        body.retired === true
          ? `${changed.name} is closed`
          : body.retired === false
            ? `${changed.name} is open again`
            : `Renamed to ${changed.name}`,
        { tone: "success" },
      );
    } catch (failure) {
      toastError(
        body.retired === true ? `Couldn’t close ${inbox.name}` : body.retired === false ? `Couldn’t reopen ${inbox.name}` : `Couldn’t rename ${inbox.name}`,
        new Error(errorMessage(failure)),
      );
    } finally {
      setBusyId("");
    }
  }

  return (
    <section className="channels-list">
      <Table
        caption="Every channel in this workspace, each way people reach it, the agent answering it, and whether it is taking new conversations"
        stack
        toolbar={toolbar}
      >
        <THead>
          <Tr>
            <Th>Channel</Th>
            <Th>Reached by</Th>
            <Th width={176}>Agent</Th>
            <Th numeric width={120}>
              Open
            </Th>
            <Th width={110}>Status</Th>
            <Th width={52} aria-label="Actions" />
          </Tr>
        </THead>
        <TBody>
          {inboxes.map((inbox) => {
            const line = media.get(inbox.id);
            return (
              <Tr key={inbox.id} data-deactivated={inbox.retiredAt ? true : undefined}>
                <Td>
                  {renaming?.id === inbox.id ? (
                    <form
                      className="channels-rename"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void patch(inbox, { name: renaming.name });
                      }}
                    >
                      <Input
                        size="sm"
                        aria-label={`Name for ${inbox.name}`}
                        required
                        maxLength={120}
                        autoFocus
                        value={renaming.name}
                        onValueChange={(name) => setRenaming({ id: inbox.id, name })}
                      />
                      <Button type="submit" variant="primary" size="sm" loading={busyId === inbox.id} loadingLabel="Saving…">
                        Save
                      </Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setRenaming(null)}>
                        Cancel
                      </Button>
                    </form>
                  ) : (
                    <IdentCell title={inbox.name} sub={inbox.slug} mono />
                  )}
                </Td>
                <Td label="Reached by">
                  <ul className="channels-media">
                    <li>
                      <Icon name="globe" size={14} className="channels-medium-icon" />
                      <span className="channels-address">
                        <a className="channels-url" href={inbox.chatUrl} target="_blank" rel="noreferrer">
                          {inbox.chatUrl}
                        </a>
                        <button
                          type="button"
                          className="fx-btn fx-btn-xs"
                          onClick={async () => {
                            if (await copyText(inbox.chatUrl)) toast(`Copied ${inbox.name}’s address`, { tone: "success" });
                            else toastError("Couldn’t copy the address", new Error("Select it and copy it by hand."));
                          }}
                        >
                          <Icon name="copy" size={12} />
                          Copy
                        </button>
                      </span>
                    </li>
                    {line?.whatsapp && (
                      <li>
                        <Icon name="smartphone" size={14} className="channels-medium-icon" />
                        <WhatsAppMedium line={line.whatsapp} admin={admin} />
                      </li>
                    )}
                    {line?.slack && (
                      <li>
                        <Icon name="hash" size={14} className="channels-medium-icon" />
                        <SlackMedium line={line.slack} admin={admin} />
                      </li>
                    )}
                  </ul>
                </Td>
                <Td label="Agent">{line ? <AgentCell agent={line.agent} /> : null}</Td>
                <Td numeric label="Open">
                  <OpenCell inbox={inbox} line={line} />
                </Td>
                <Td label="Status">
                  <Chip
                    size="sm"
                    tone={inbox.retiredAt ? "quiet" : "success"}
                    icon={<Icon name={inbox.retiredAt ? "lock" : "circle-check"} size={12} />}
                  >
                    {inbox.retiredAt ? "Closed" : "Open"}
                  </Chip>
                </Td>
                <Td>
                  <RowActions
                    label={`Actions for ${inbox.name}`}
                    actions={[
                      // A new tab, as the inbox's own "Open chat" is: the visitor's page, without leaving this screen.
                      { label: "Open chat page", icon: <Icon name="link-2" size={16} />, run: () => void window.open(inbox.chatUrl, "_blank", "noopener") },
                      {
                        label: "Rename",
                        icon: <Icon name="pencil" size={16} />,
                        hidden: !admin,
                        disabled: busyId === inbox.id,
                        run: () => setRenaming({ id: inbox.id, name: inbox.name }),
                      },
                      inbox.retiredAt
                        ? {
                            // Reopening only puts a channel back, so it is not confirmed.
                            label: "Reopen",
                            icon: <Icon name="unlock" size={16} />,
                            hidden: !admin,
                            disabled: busyId === inbox.id,
                            run: () => patch(inbox, { retired: false }),
                          }
                        : {
                            /* Closing stops an address working, and that address may
                               already be printed on a contact page or a QR code, so
                               the confirm names exactly what it discards (canon §10):
                               the address that stops, and the conversations that do
                               not. `RowActions` asks through the suite's
                               `ConfirmDialog`, where Cancel holds the focus. A
                               WhatsApp number keeps routing here (lib/domain/inboxes.ts),
                               so the confirm says that too. */
                            label: "Close",
                            icon: <Icon name="lock" size={16} />,
                            tone: "danger",
                            hidden: !admin,
                            disabled: busyId === inbox.id,
                            confirm: {
                              title: `Close ${inbox.name}?`,
                              message: `${inbox.chatUrl} stops working: anyone who opens it is told the channel is not taking new conversations. The ${inbox.conversations} ${inbox.conversations === 1 ? "conversation" : "conversations"} it already has stay where they are, and you can reopen it here.${line?.whatsapp && line.whatsapp.state !== "disconnected" ? " Its WhatsApp number keeps delivering here until you route it elsewhere in Settings." : ""}`,
                              confirmLabel: "Close channel",
                            },
                            run: () => patch(inbox, { retired: true }),
                          },
                    ]}
                  />
                </Td>
              </Tr>
            );
          })}
          {!inboxes.length && (
            <TableEmpty columns={6} filtered title="No channel matches" hint="Clear the search or show all channels." headingLevel={3} />
          )}
        </TBody>
      </Table>
    </section>
  );
}

const WHATSAPP_STATE: Record<WhatsAppLine["state"], { word: string; tone: "success" | "warning" | "danger" | "quiet" }> = {
  active: { word: "Active", tone: "success" },
  failing: { word: "Failing", tone: "danger" },
  disconnected: { word: "Disconnected", tone: "quiet" },
  disabled: { word: "Turned off", tone: "quiet" },
};

/** The connection's error codes, in the words Settings › WhatsApp uses for them. */
function whatsAppProblem(code: string | null): string {
  if (code === "token_revoked") return "Meta no longer accepts the access token";
  if (code === "unreadable") return "the stored credentials can’t be read";
  if (code === "bad_signature") return "a webhook arrived with a signature that doesn’t match";
  return code ? `last error ${code}` : "not working";
}

function whatsAppDetail(line: WhatsAppLine): string {
  if (line.state === "disabled") return "WhatsApp is turned off in this install’s environment";
  if (line.state === "failing") return whatsAppProblem(line.lastError);
  if (line.state === "disconnected") return "no longer delivering here";
  return line.lastEventAt ? `last event ${formatRelativeTime(line.lastEventAt, { style: "narrow" })}` : "no messages yet";
}

function WhatsAppMedium({ line, admin }: { line: WhatsAppLine; admin: boolean }) {
  const state = WHATSAPP_STATE[line.state];
  return (
    <span className="channels-medium">
      <span>
        WhatsApp <strong className="channels-number">{line.displayNumber ?? "number"}</strong>
        {line.verifiedName ? ` · ${line.verifiedName}` : ""}
      </span>
      <Chip size="sm" tone={state.tone}>
        {state.word}
      </Chip>
      <span className="channels-medium-note">{whatsAppDetail(line)}</span>
      {admin && <SettingsLink tab="whatsapp">WhatsApp settings</SettingsLink>}
    </span>
  );
}

type SlackLine = NonNullable<ChannelView["slack"]>;
const SLACK_STATE: Record<SlackLine["state"], { word: string; tone: "success" | "warning" | "danger" | "quiet" }> = {
  ok: { word: "Mirroring", tone: "success" },
  unchecked: { word: "Not checked", tone: "warning" },
  missing: { word: "Channel missing", tone: "danger" },
  failing: { word: "Failing", tone: "danger" },
  disconnected: { word: "App disconnected", tone: "quiet" },
};

function SlackMedium({ line, admin }: { line: SlackLine; admin: boolean }) {
  const state = SLACK_STATE[line.state];
  const label = line.channelLabel ? `#${line.channelLabel}` : "a Slack channel";
  return (
    <span className="channels-medium">
      <span>
        {line.delivery === "webhook" ? (
          "Slack notices, by webhook"
        ) : (
          <>
            Slack{" "}
            {line.channelUrl ? (
              <a href={line.channelUrl} target="_blank" rel="noreferrer">
                {label}
              </a>
            ) : (
              label
            )}
          </>
        )}
      </span>
      <Chip size="sm" tone={state.tone}>
        {line.delivery === "webhook" && line.state === "ok" ? "Posting" : state.word}
      </Chip>
      {admin && <SettingsLink tab="slack">Slack settings</SettingsLink>}
    </span>
  );
}

function SettingsLink({ tab, children }: { tab: "whatsapp" | "slack"; children: ReactNode }) {
  return (
    <a className="channels-settings-link" href={`/settings?tab=${tab}`}>
      {children}
    </a>
  );
}

const AGENT_STATE: Record<ChannelView["agent"]["status"], { word: string; tone: "success" | "warning" | "accent" | "quiet" }> = {
  off: { word: "Off", tone: "quiet" },
  drafting: { word: "Drafts replies", tone: "accent" },
  answering: { word: "Answering", tone: "success" },
  suspended: { word: "Auto suspended", tone: "warning" },
  unavailable: { word: "No model", tone: "warning" },
};

function AgentCell({ agent }: { agent: ChannelView["agent"] }) {
  const state = AGENT_STATE[agent.status];
  return (
    <span className="channels-agent">
      <Chip size="sm" tone={state.tone} icon={<Icon name={agent.status === "off" ? "bot-off" : "bot"} size={12} />}>
        {state.word}
      </Chip>
      {agent.status !== "off" && (
        <span className="channels-medium-note">
          {agent.name}
          {agent.handling > 0 ? ` · handling ${agent.handling}` : ""}
        </span>
      )}
    </span>
  );
}

function OpenCell({ inbox, line }: { inbox: Inbox; line: ChannelView | undefined }) {
  if (!line) return <>{inbox.conversations}</>;
  const parts = [
    line.open.whatsapp > 0 || line.whatsapp ? `${line.open.web} web · ${line.open.whatsapp} WhatsApp` : null,
    line.open.inSlack > 0 ? `${line.open.inSlack} in Slack` : null,
  ].filter(Boolean);
  return (
    <span className="channels-open">
      <span>{line.open.total}</span>
      <span className="channels-medium-note">
        {parts.length ? `${parts.join(" · ")} · ` : ""}
        {inbox.conversations} in all
      </span>
    </span>
  );
}

/** What is connected and running but answers no inbox: said once, above the table, so it cannot hide. */
function Unrouted({ unrouted, admin }: { unrouted: ChannelsOverview["unrouted"]; admin: boolean }) {
  if (!unrouted.whatsapp && !unrouted.slack) return null;
  return (
    <div className="channels-unrouted">
      {unrouted.whatsapp && (
        <Alert
          tone="warning"
          size="sm"
          action={admin ? <SettingsLink tab="whatsapp">Choose its inbox</SettingsLink> : undefined}
        >
          WhatsApp {unrouted.whatsapp.displayNumber ?? "number"} is connected but routes to no inbox, so messages sent to it
          have nowhere to land.
        </Alert>
      )}
      {unrouted.slack && (
        <Alert tone="info" size="sm" action={admin ? <SettingsLink tab="slack">Choose a channel</SettingsLink> : undefined}>
          Slack workspace {unrouted.slack.workspace} is connected{unrouted.slack.state === "failing" ? " but failing" : ""}, and no
          inbox mirrors its conversations into it yet.
        </Alert>
      )}
    </div>
  );
}

const EMPTY = { name: "", slug: "" };

function NewChannel({
  userId,
  onCreated,
  onClose,
}: {
  userId: string;
  onCreated: (inbox: Inbox) => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      onCreated(await write<Inbox>("/inboxes", form, "POST", { "X-Communications-User": userId }));
      setForm(EMPTY);
    } catch (failure) {
      // Said once, as the toast: a two-field dialog is never out of view, and the toast is drawn inside it.
      toastError("Could not add the channel", failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent closeLabel="Close">
        <form onSubmit={submit}>
          <DialogTitle>Add a channel</DialogTitle>
          <DialogDescription>
            A channel is an inbox plus the address customers open to reach it.
          </DialogDescription>
          <fieldset className="channels-new" disabled={busy}>
            <Field label="Name" hint="What your team calls this inbox.">
              <Input
                required
                maxLength={120}
                placeholder="Support"
                value={form.name}
                onValueChange={(name) => setForm({ ...form, name })}
              />
            </Field>
            <Field
              label="Address"
              hint="The end of the link people open, so keep it short and readable: lowercase letters, digits and single hyphens. It cannot be changed afterwards without breaking links already shared."
            >
              <Input
                required
                maxLength={60}
                placeholder="support"
                spellCheck={false}
                value={form.slug}
                onValueChange={(slug) => setForm({ ...form, slug })}
              />
            </Field>
          </fieldset>
          <DialogFooter>
            <Button type="button" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={busy} loadingLabel="Adding…">
              Add channel
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
