"use client";
import { useState } from "react";
import { errorMessage, write } from "@/lib/client/api";
import type { ChannelView, StaffWorkspace } from "@/lib/client/types";
import { Button, Chip } from "@/packages/brand/react/controls";
import { CopyField } from "@/packages/brand/react/copy";
import { Dialog, DialogContent, DialogFooter, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Field } from "@/packages/brand/react/Form";
import { HeadBand } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { AgentSettings } from "./AgentSettings";
import { SlackChannel } from "./SlackChannel";
import { WebsiteChat } from "./WebsiteChat";

type Inbox = StaffWorkspace["inboxes"][number];

/** One channel, for the people who can manage Culpeo: its address, and everything set for it, in one place. */
export function ChannelPage({ inbox, line, workspace, onChanged, refresh }: {
  inbox: Inbox;
  /** Its media, once `GET /api/channels` has answered. */
  line?: ChannelView;
  workspace: StaffWorkspace;
  onChanged: (inbox: Inbox) => void;
  refresh: () => void;
}) {
  const confirm = useConfirm();
  const [renaming, setRenaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const userId = workspace.user.id;

  async function patch(body: { name?: string; retired?: boolean }, done: (changed: Inbox) => string, failed: string) {
    if (busy) return;
    setBusy(true);
    try {
      const changed = await write<Inbox>(`/inboxes/${inbox.id}`, body, "PATCH", { "X-Communications-User": userId });
      onChanged(changed);
      setRenaming(false);
      toast(done(changed), { tone: "success" });
    } catch (failure) {
      toastError(failed, new Error(errorMessage(failure)));
    } finally {
      setBusy(false);
    }
  }

  // The address may already be printed on a contact page, so closing it names what stops and what does not. A WhatsApp
  // number keeps delivering to a closed channel (lib/domain/inboxes.ts).
  async function close() {
    const whatsapp = line?.whatsapp && line.whatsapp.state !== "disconnected" ? " Its WhatsApp number keeps delivering here." : "";
    const ok = await confirm({
      title: `Close ${inbox.name}?`,
      message: `${inbox.chatUrl} stops taking new conversations. The ${inbox.conversations} it already has stay, and you can reopen it here.${whatsapp}`,
      confirmLabel: "Close channel",
    });
    if (ok) await patch({ retired: true }, (changed) => `${changed.name} is closed`, `Couldn’t close ${inbox.name}`);
  }

  return (
    <>
      <HeadBand>
        <PageHeader
          back={{ href: "/channels", label: "Channels" }}
          title={inbox.name}
          state={inbox.retiredAt ? <Chip size="sm" tone="quiet" icon={<Icon name="lock" size={12} />}>Closed</Chip> : undefined}
          actions={
            <>
              <a className="fx-btn" href={inbox.chatUrl} target="_blank" rel="noreferrer">
                <Icon name="arrow-up-right" size={16} />
                Open chat page
              </a>
              <RowActions
                label={`Actions for ${inbox.name}`}
                actions={[
                  { label: "Rename", icon: <Icon name="pencil" size={16} />, disabled: busy, run: () => setRenaming(true) },
                  inbox.retiredAt
                    ? { label: "Reopen", icon: <Icon name="unlock" size={16} />, disabled: busy, run: () => patch({ retired: false }, (changed) => `${changed.name} is open again`, `Couldn’t reopen ${inbox.name}`) }
                    : { label: "Close", icon: <Icon name="lock" size={16} />, tone: "danger", disabled: busy, run: close },
                ]}
              />
            </>
          }
        />
      </HeadBand>
      <div className="page">
        <div className="fx-field channels-address">
          <span className="fx-label">Its address</span>
          <CopyField value={inbox.chatUrl} label="Address" action="Copy address" />
          <p className="fx-hint">Send people here from an email, a contact page or a QR code.</p>
        </div>
        <WebsiteChat inboxId={inbox.id} userId={userId} />
        <AgentSettings inboxId={inbox.id} userId={userId} onChange={refresh} />
        {workspace.connectors.includes("slack") && <SlackChannel inboxId={inbox.id} userId={userId} onChange={refresh} />}
      </div>
      {renaming && <Rename name={inbox.name} busy={busy} close={() => setRenaming(false)} save={(name) => void patch({ name }, (changed) => `Renamed to ${changed.name}`, `Couldn’t rename ${inbox.name}`)} />}
    </>
  );
}

function Rename({ name: current, busy, close, save }: { name: string; busy: boolean; close: () => void; save: (name: string) => void }) {
  const [name, setName] = useState(current);
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent closeLabel="Close">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save(name);
          }}
        >
          <DialogTitle>Rename the channel</DialogTitle>
          <fieldset className="channels-new" disabled={busy}>
            <Field label="Name" hint="Its address stays the same.">
              <Input required maxLength={120} autoFocus value={name} onValueChange={setName} />
            </Field>
          </fieldset>
          <DialogFooter>
            <Button type="button" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={busy} loadingLabel="Saving…">
              Rename
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
