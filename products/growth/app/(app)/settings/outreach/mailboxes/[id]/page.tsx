import type { Metadata } from "next";
import { notFound } from "next/navigation";
import NextLink from "next/link";
import { Chip } from "@/packages/brand/react/controls";
import { Facts } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert, Meter } from "@/packages/brand/react/Notice";
import { MailboxDaysChart } from "@/components/outbound/MailboxDaysChart";
import { MailboxLimitsForm, MailboxPageActions } from "@/components/outbound/MailboxControls";
import { ChangeConnectionForm } from "@/components/outbound/ConnectMailboxForm";
import { ServiceName } from "@/components/settings/ServiceName";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { dayWords } from "@/lib/time/words";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { mailboxDays, outreachMailboxOf } from "@/lib/outbound/mailboxes";
import { OUTREACH_SETTINGS_WORDS } from "@/lib/outbound/mail-words";
import { changeConnectionAction, pauseMailboxAction, removeMailboxAction, resumeMailboxAction, setMailboxLimitsAction } from "./actions";

export const metadata: Metadata = { title: "Mailbox" };
export const dynamic = "force-dynamic";

const PROVIDER: Readonly<Record<string, string>> = { google: "Google", microsoft: "Microsoft", smtp: "Another mail service", practice: "Practice" };
const POSTMASTER: Readonly<Record<string, { label: string; href: string }>> = {
  google: { label: "Google Postmaster Tools", href: "https://postmaster.google.com/" },
  microsoft: { label: "Microsoft's sender support", href: "https://sendersupport.olc.protection.outlook.com/" },
};

export default async function MailboxPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requirePageUser();
  const mailbox = await outreachMailboxOf(getDb(), id);
  if (!mailbox) notFound();
  const days = await mailboxDays(getDb(), id);
  const manager = canManage(user) && user.kind !== "agent";
  const mine = user.id === mailbox.ownerId && user.kind === "person";
  const sum = (what: "sent" | "bounced" | "blocked" | "replied" | "conversation") => days.reduce((n, d) => n + d[what], 0);
  const ordered = [...days].reverse();
  const postmaster = POSTMASTER[mailbox.provider] ?? POSTMASTER.google!;

  return (
    <SettingsFrame user={user} current="outreach" title={mailbox.address}>
      <SettingsSection
        titleHidden title={mailbox.address}
        description={
          <ServiceName service={mailbox.provider} fallback="mail">
            {`${mailbox.ownerName ?? "A member"}'s cold email mailbox on ${mailbox.domain}, through ${PROVIDER[mailbox.provider] ?? "a mail service"}. ${mailbox.rampWords}.`}
          </ServiceName>
        }
        actions={
          <span className="growth-chips">
            <Chip tone={mailbox.state === "active" ? "success" : mailbox.state === "paused" ? "warning" : mailbox.state === "disconnected" ? "danger" : "neutral"}>
              {mailbox.state === "active" ? "Active" : mailbox.state === "paused" ? "Paused" : mailbox.state === "disconnected" ? "Disconnected" : "Connecting"}
            </Chip>
          </span>
        }
      >
        <div className="growth-stack">
          {mailbox.pausedWords ? (
            <Alert tone="warning" title={mailbox.pausedWords} role="note" live="off">
              It sends and reads nothing while paused.
              {manager ? " Resume it when you have looked at why it paused." : ""}
            </Alert>
          ) : null}
          {mailbox.syncError ? (
            <Alert
              tone="danger"
              title="Its last read failed"
              role="note"
              live="off"
            >
              {mailbox.syncError}
              {mailbox.state === "disconnected" && mailbox.provider !== "smtp" ? " Google and Microsoft mailboxes are connected through the suite's sign-in on the mailboxes page." : ""}
            </Alert>
          ) : null}
          <MailboxPageActions address={mailbox.address} manager={manager} paused={mailbox.state === "paused"} connected={mailbox.state !== "disconnected"} pause={pauseMailboxAction.bind(null, id)} resume={resumeMailboxAction.bind(null, id)} remove={removeMailboxAction.bind(null, id)} />
          {ordered.some((d) => d.sent > 0) || mailbox.today.sent > 0 ? (
            <>
              <Meter value={mailbox.today.sent} max={Math.max(mailbox.today.cap, 1)} label="Today's sends" aria-valuetext={`${mailbox.today.sent} of ${mailbox.today.cap} sends today, ${mailbox.today.conversation} replies to people who wrote back`} />
              <MailboxDaysChart days={ordered.map((d) => d.day)} caps={ordered.map((d) => d.cap)} sends={ordered.map((d) => d.sent)} />
            </>
          ) : (
            <p className="growth-muted">{`Nothing sent yet. Its sends, against its cap of ${mailbox.today.cap} today, show here day by day once it starts.`}</p>
          )}
          <Facts
            columns={1}
            items={[
              ...(sum("sent") + sum("conversation") + sum("replied") > 0
                ? [
                    { label: "Sent, last 30 days", value: String(sum("sent")) },
                    { label: "Replies to people who wrote", value: String(sum("conversation")) },
                    { label: "Bounced", value: String(sum("bounced")) },
                    { label: "Blocked", value: String(sum("blocked")) },
                    { label: "Replies received", value: String(sum("replied")) },
                  ]
                : []),
              { label: "The ceiling that applies", value: `${mailbox.ceilingNow} a day${mailbox.ceiling === null ? " (the workspace's)" : " (its own)"}` },
              { label: "Ramp started", value: mailbox.rampStartedOn ? dayWords(mailbox.rampStartedOn) : "Not yet: its first week" },
              ...(mailbox.rampWeeksBack ? [{ label: "Weeks put back by pauses", value: String(mailbox.rampWeeksBack) }] : []),
            ]}
          />
          {mailbox.syncedAt ? (
            <p className="growth-muted">
              It last read its mail <LocalTime at={mailbox.syncedAt.toISOString()} format="relative" />. A mailbox that cannot read its replies must not send.
            </p>
          ) : (
            <p className="growth-muted">It has not read its mail yet.</p>
          )}
        </div>
      </SettingsSection>

      {mine || manager ? (
        <SettingsSection title="The signature and the ceiling" description="The signature goes under every message this mailbox sends. Its own ceiling, when it is lower than the workspace's, is the most it sends in a day.">
          <MailboxLimitsForm signature={mailbox.signature} ceiling={mailbox.ceiling} save={setMailboxLimitsAction.bind(null, id)} />
        </SettingsSection>
      ) : null}

      {(mine || manager) && mailbox.provider === "smtp" ? (
        <SettingsSection title="The connection" description="Its mail servers, the security and the sign-in. A change is proved like connecting: a login to both, then a message to the owner's own address. The password is sealed and never shown.">
          <ChangeConnectionForm change={changeConnectionAction.bind(null, id)} smtpDefault="smtp.yourmailservice.com" />
        </SettingsSection>
      ) : null}

      <SettingsSection title="Deliverability" description={OUTREACH_SETTINGS_WORDS.ours}>
        <p className="growth-muted">
          Watch this domain&apos;s reputation with its provider:{" "}
          <Link asChild>
            <NextLink href={postmaster.href} target="_blank" rel="noopener noreferrer">
              {postmaster.label}
            </NextLink>
          </Link>
          .
        </p>
      </SettingsSection>
    </SettingsFrame>
  );
}
