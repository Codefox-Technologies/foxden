import { Chip } from "@/packages/brand/react/controls";
import { Facts } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/components/settings/Section";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { ActionButton } from "@/components/delivery/ServiceControls";
import { MailboxDialog, RemoveMailbox } from "@/components/delivery/MailboxControls";
import { figure } from "@/lib/audience/words";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { mailboxView, MOVE_TO } from "@/lib/delivery/mailbox/mailbox";
import { practiceMailboxAllowed } from "@/lib/delivery/mailbox/practice";
import { MAILBOX_EMPTY, MAILBOX_STATE_WORDS } from "@/lib/delivery/words";
import { checkMailboxAction, readMailboxAction, removeMailboxAction, setMailboxAction } from "./mailbox-actions";

/**
 * Set up and Change carry a password, so they are this page's alone; Read now, Check and Remove are the tools'
 * too.
 */
export async function BounceMailbox() {
  const m = await mailboxView(getDb());
  const practiceOffered = practiceMailboxAllowed();
  if (!m) {
    return (
      <SettingsSection id="mailbox" title="Bounce mailbox" description={MAILBOX_EMPTY} actions={<MailboxDialog action={setMailboxAction} given={null} defaultMoveTo={MOVE_TO} practiceOffered={practiceOffered} small />} />
    );
  }
  const state = MAILBOX_STATE_WORDS[m.state];
  return (
    <SettingsSection
      id="mailbox"
      title="Bounce mailbox"
      description={`${m.address}${m.practice ? ", a practice mailbox: it reads this server's test mailbox" : ""}`}
      actions={
        <>
          <Chip tone={state.tone} size="sm">
            {state.label}
          </Chip>
          <ActionButton action={checkMailboxAction} label="Check" pending="Signing in…" icon="check" />
          <ActionButton action={readMailboxAction} label="Read now" pending="Queueing…" icon="refresh-cw" />
          <MailboxDialog
            action={setMailboxAction}
            given={{ address: m.address, host: m.host, port: m.port, security: m.security, username: m.username, folder: m.folder, afterRead: m.afterRead, moveTo: m.moveTo, practice: m.practice }}
            defaultMoveTo={MOVE_TO}
            practiceOffered={practiceOffered}
            small
          />
          <RemoveMailbox run={removeMailboxAction} />
        </>
      }
    >
      <div className="growth-stack">
        {m.state === "failing" || m.state === "unreadable" ? (
          <Alert tone="danger" title="The bounce mailbox could not be read" role="note" live="off">
            {m.stateWords ?? ""} Nothing is lost: the reports wait in the folder until {HEAD.name} can read it again.
          </Alert>
        ) : null}
        <Facts
          columns={1}
          items={[
            { label: "Last read", value: m.readAt ? <LocalTime at={m.readAt.toISOString()} format="relative" /> : "Not yet" },
            { label: "Reports in 7 days", value: m.week.read ? `${figure(m.week.read)} read, ${m.week.matched === 0 ? "none" : figure(m.week.matched)} matched to the message that bounced` : "None" },
            { label: "Reports here", value: m.services.length ? m.services.map((s) => s.name).join(", ") : "No service yet: choose Bounce mailbox in a mail server's Reports" },
          ]}
        />
      </div>
    </SettingsSection>
  );
}
