"use client";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { formatRelativeTime } from "@codefox/shared/format";
import { errorMessage, write } from "@/lib/client/api";
import { usePoll } from "@/lib/client/poll";
import type { ChannelsOverview, ChannelView, StaffWorkspace, WhatsAppLine } from "@/lib/client/types";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, SectionHead } from "@/packages/brand/react/Frame";
import { Table, THead, TBody, Tr, Th, Td, IdentCell } from "@/packages/brand/react/Table";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Alert } from "@/packages/brand/react/Notice";
import { Icon } from "@/packages/brand/react/icons";
import { copyText } from "@/packages/brand/react/copy";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { AppShell } from "../AppShell";
import { WorkspaceGate } from "../WorkspaceGate";
import { ErrorNotice } from "../ErrorNotice";
import { ChannelPage } from "./ChannelPage";
import { SlackApp } from "./SlackApp";
import { WhatsAppNumber } from "./WhatsAppNumber";
import "./channels.css";

export function ChannelsWorkspace() {
  return <WorkspaceGate>{(workspace) => <ChannelsPage workspace={workspace} />}</WorkspaceGate>;
}

type Inbox = StaffWorkspace["inboxes"][number];

const byName = (a: Inbox, b: Inbox) => a.name.localeCompare(b.name);

function ChannelsPage({ workspace }: { workspace: StaffWorkspace }) {
  const [inboxes, setInboxes] = useState<Inbox[]>([...workspace.inboxes].sort(byName));
  const [turn, setTurn] = useState(0);
  const manage = workspace.user.role === "admin";
  const asked = useSearchParams().get("channel");
  const opened = manage ? inboxes.find((one) => one.id === asked) : undefined;
  // The media and the agent, by inbox. The rows themselves come from the workspace so the page draws at once.
  const channels = usePoll<ChannelsOverview>("/channels", turn, {}, 30_000);
  const media = useMemo(() => new Map((channels.data?.inboxes ?? []).map((one) => [one.id, one])), [channels.data]);
  const refresh = () => setTurn((n) => n + 1);

  return (
    <AppShell workspace={workspace}>
      <div className="page-scroll" key={opened?.id ?? "list"}>
        {opened ? (
          <ChannelPage
            inbox={opened}
            line={media.get(opened.id)}
            workspace={workspace}
            onChanged={(changed) => {
              setInboxes((all) => all.map((one) => (one.id === changed.id ? changed : one)).sort(byName));
              refresh();
            }}
            refresh={refresh}
          />
        ) : (
          <ChannelList
            workspace={workspace}
            inboxes={inboxes}
            media={media}
            unrouted={channels.data?.unrouted}
            error={channels.error && !channels.data ? errorMessage(channels.error) : ""}
            manage={manage}
            onCreated={(inbox) => {
              setInboxes((all) => [...all, inbox].sort(byName));
              refresh();
            }}
            refresh={refresh}
          />
        )}
      </div>
    </AppShell>
  );
}

function ChannelList({ workspace, inboxes, media, unrouted, error, manage, onCreated, refresh }: {
  workspace: StaffWorkspace;
  inboxes: Inbox[];
  media: Map<string, ChannelView>;
  unrouted?: ChannelsOverview["unrouted"];
  error: string;
  manage: boolean;
  onCreated: (inbox: Inbox) => void;
  refresh: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const addButton = manage ? (
    <Button type="button" variant="primary" onClick={() => setAdding(true)}>
      <Icon name="plus" />
      Add channel
    </Button>
  ) : null;
  return (
    <>
      <HeadBand>
        <PageHeader title="Channels" description="How customers reach you, and who answers first." actions={addButton} />
      </HeadBand>
      <div className="page">
        {/* The rows are the workspace's, so they draw either way; what a failed first read leaves out is said. */}
        {error && (
          <ErrorNotice retryLabel="Reload channels" onRetry={refresh}>
            {`How each channel is reached could not be loaded. ${error}`}
          </ErrorNotice>
        )}
        {unrouted?.whatsapp && (
          <Alert tone="warning" size="sm">
            {`WhatsApp ${unrouted.whatsapp.displayNumber ?? "number"} is connected but lands in no channel, so messages to it have nowhere to go.`}
          </Alert>
        )}
        {inboxes.length === 0 ? (
          <EmptyState
            icon={(props) => <Icon name="messages-square" {...props} />}
            title="No channels yet"
            hint={manage ? "The first one you add gets its own address straight away." : "Someone who can manage Culpeo adds the first channel. Its address is what you send customers."}
            action={addButton}
          />
        ) : (
          <ChannelTable inboxes={inboxes} media={media} manage={manage} />
        )}
        {manage && <Connections workspace={workspace} refresh={refresh} />}
      </div>
      {adding && (
        <NewChannel
          userId={workspace.user.id}
          onClose={() => setAdding(false)}
          onCreated={(inbox) => {
            onCreated(inbox);
            setAdding(false);
            toast(`${inbox.name} is open at ${inbox.chatUrl}`, { tone: "success" });
          }}
        />
      )}
    </>
  );
}

/** What every channel shares: the workspace's Slack app and its WhatsApp number, where this install offers them. */
function Connections({ workspace, refresh }: { workspace: StaffWorkspace; refresh: () => void }) {
  const here = useRef<HTMLElement>(null);
  // A channel's Slack card links here. The page draws after the browser has looked for the anchor, so it is met by hand.
  useEffect(() => {
    if (location.hash === "#connections") here.current?.scrollIntoView();
  }, []);
  const { connectors, inboxes, user } = workspace;
  if (!connectors.length) return null;
  return (
    <section ref={here} id="connections" className="channels-connections">
      <SectionHead title="Connections" aside="Set once for the whole workspace." ruled />
      {connectors.includes("slack") && <SlackApp userId={user.id} onChange={refresh} />}
      {connectors.includes("whatsapp") && <WhatsAppNumber userId={user.id} inboxes={inboxes} onChange={refresh} />}
    </section>
  );
}

function ChannelTable({ inboxes, media, manage }: { inboxes: Inbox[]; media: Map<string, ChannelView>; manage: boolean }) {
  return (
    <section className="channels-list">
      <Table caption="Every channel, how people reach it, who answers first, and how many of its conversations are open" stack>
        <THead>
          <Tr>
            <Th>Channel</Th>
            <Th>Reached by</Th>
            <Th width={190}>Agent</Th>
            <Th numeric width={150}>
              Open conversations
            </Th>
          </Tr>
        </THead>
        <TBody>
          {inboxes.map((inbox) => {
            const line = media.get(inbox.id);
            return (
              <Tr key={inbox.id} data-deactivated={inbox.retiredAt ? true : undefined}>
                <Td>
                  <IdentCell
                    title={manage ? <Link href={`/channels?channel=${inbox.id}`}>{inbox.name}</Link> : inbox.name}
                    sub={inbox.retiredAt ? "Closed to new conversations" : undefined}
                  />
                </Td>
                <Td label="Reached by">
                  <ul className="channels-media">
                    <li>
                      <Icon name="globe" size={14} className="channels-medium-icon" />
                      <a className="channels-url" href={inbox.chatUrl} target="_blank" rel="noreferrer">
                        {inbox.chatUrl}
                      </a>
                      <Button
                        type="button"
                        size="xs"
                        onClick={async () => {
                          if (await copyText(inbox.chatUrl)) toast(`Copied ${inbox.name}’s address`, { tone: "success" });
                          else toastError("Couldn’t copy the address", new Error("Select it and copy it by hand."));
                        }}
                      >
                        Copy
                      </Button>
                    </li>
                    {inbox.emailAddress && (
                      <li>
                        <Icon name="mail" size={14} className="channels-medium-icon" />
                        <span className="channels-url">{inbox.emailAddress}</span>
                        <Button
                          type="button"
                          size="xs"
                          onClick={async () => {
                            if (await copyText(inbox.emailAddress!)) toast(`Copied ${inbox.name}’s email address`, { tone: "success" });
                            else toastError("Couldn’t copy the address", new Error("Select it and copy it by hand."));
                          }}
                        >
                          Copy
                        </Button>
                      </li>
                    )}
                    {line?.whatsapp && (
                      <li>
                        <Icon name="smartphone" size={14} className="channels-medium-icon" />
                        <WhatsAppMedium line={line.whatsapp} />
                      </li>
                    )}
                    {line?.slack && (
                      <li>
                        <Icon name="hash" size={14} className="channels-medium-icon" />
                        <SlackMedium line={line.slack} />
                      </li>
                    )}
                  </ul>
                </Td>
                <Td label="Agent">{line ? <AgentCell agent={line.agent} /> : null}</Td>
                <Td numeric label="Open conversations">
                  {line ? <Link href={`/inbox?inbox=${inbox.id}`}>{line.open.total}</Link> : null}
                </Td>
              </Tr>
            );
          })}
        </TBody>
      </Table>
    </section>
  );
}

const WHATSAPP_STATE: Record<WhatsAppLine["state"], { word: string; tone: "success" | "danger" | "quiet" }> = {
  active: { word: "Active", tone: "success" },
  failing: { word: "Failing", tone: "danger" },
  disconnected: { word: "Disconnected", tone: "quiet" },
  disabled: { word: "Turned off", tone: "quiet" },
};

function WhatsAppMedium({ line }: { line: WhatsAppLine }) {
  const state = WHATSAPP_STATE[line.state];
  return (
    <span className="channels-medium">
      <span>
        WhatsApp <strong className="channels-number">{line.displayNumber ?? "number"}</strong>
      </span>
      <Chip size="sm" tone={state.tone}>
        {state.word}
      </Chip>
      {line.state === "active" && line.lastEventAt && <span className="channels-medium-note">{`last message ${formatRelativeTime(line.lastEventAt, { style: "narrow" })}`}</span>}
    </span>
  );
}

type SlackLine = NonNullable<ChannelView["slack"]>;
const SLACK_STATE: Record<SlackLine["state"], { word: string; tone: "success" | "warning" | "danger" | "quiet" }> = {
  ok: { word: "Mirroring", tone: "success" },
  unchecked: { word: "Not checked", tone: "warning" },
  missing: { word: "Can’t post", tone: "danger" },
  failing: { word: "Failing", tone: "danger" },
  disconnected: { word: "App disconnected", tone: "quiet" },
};

function SlackMedium({ line }: { line: SlackLine }) {
  const state = SLACK_STATE[line.state];
  const label = line.channelLabel ? `#${line.channelLabel}` : "a channel";
  return (
    <span className="channels-medium">
      <span>
        Slack{" "}
        {line.channelUrl ? (
          <a href={line.channelUrl} target="_blank" rel="noreferrer">
            {label}
          </a>
        ) : (
          label
        )}
      </span>
      <Chip size="sm" tone={state.tone}>
        {state.word}
      </Chip>
    </span>
  );
}

const AGENT_STATE: Record<ChannelView["agent"]["status"], { word: string; tone: "success" | "warning" | "accent" | "quiet" }> = {
  off: { word: "Off", tone: "quiet" },
  drafting: { word: "Drafts replies", tone: "accent" },
  answering: { word: "Answering", tone: "success" },
  suspended: { word: "Suspended", tone: "warning" },
  unavailable: { word: "No model", tone: "warning" },
};

function AgentCell({ agent }: { agent: ChannelView["agent"] }) {
  const state = AGENT_STATE[agent.status];
  return (
    <span className="channels-medium">
      <Chip size="sm" tone={state.tone} icon={<Icon name={agent.status === "off" ? "bot-off" : "bot"} size={12} />}>
        {state.word}
      </Chip>
      {agent.handling > 0 && <span className="channels-medium-note">handling {agent.handling}</span>}
    </span>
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
          <fieldset className="channels-new" disabled={busy}>
            <Field label="Name" hint="What your team calls it.">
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
              hint="The end of the link people open: lowercase letters, digits and single hyphens. It cannot be changed later."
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
