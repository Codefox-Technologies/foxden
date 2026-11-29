/**
 * Settings, Email (design §9, §11.3), a manager's: whether mail is set up (`email()`: the
 * address it is sent from, never the key), what it is used for, and a test message to the manager asking.
 * Without it nothing is sent, and nothing that needs a code is offered.
 */
import { requirePageUser } from "@/lib/auth/require";
import { email, type EmailConfig } from "@/lib/config/env";
import { Chip } from "@/packages/brand/react/controls";
import { TestMailForm } from "./EmailForms";
import { StateChip } from "@/components/StateChip";
import { Facts } from "@/packages/brand/react/Frame";
import { SettingsCard } from "./SettingsCard";

/** How mail leaves this box and the address it comes from, or null while it is not set up. */
export type MailSetUp = Pick<EmailConfig, "backend" | "from"> | null;

export async function EmailConnection() {
  const user = await requirePageUser();
  if (user.role !== "admin") return null;
  const mail = email();
  return <EmailConnectionPanel mail={mail && { backend: mail.backend, from: mail.from }} />;
}

/** The address mail comes from as a person reads it: "Vulpes (library@example.com)", never "Vulpes <library@example.com>". */
const sender = (from: string) => from.replace(/^\s*(.*?)\s*<([^<>]+)>\s*$/, (_, name: string, address: string) => (name ? `${name} (${address})` : address));

/** What carries the mail, as a fact names it: the service this server is set up with, never assumed. */
const THROUGH: Record<EmailConfig["backend"], string> = { resend: "Resend", smtp: "Your own mail server" };

export function EmailConnectionPanel({ mail }: { mail: MailSetUp }) {
  return (
    <SettingsCard
      id="settings-email"
      title="Email"
      subtitle={mail ? "Vulpes sends share links to people outside, the codes that check their address, and notifications." : "Nothing is sent yet, and nothing that needs a code by email is offered."}
      aside={mail ? <StateChip state="success">Set up</StateChip> : <Chip tone="quiet">Not set up</Chip>}
      actions={mail ? <TestMailForm /> : undefined}
    >
      {mail ? (
        <Facts
          items={[
            { label: "Sent as", value: sender(mail.from) },
            { label: "Sent through", value: THROUGH[mail.backend] },
            { label: "Before you share outside", value: `Check that your sending domain is verified ${mail.backend === "smtp" ? "with your mail provider" : "in Resend"} (SPF and DKIM), or mail may not arrive.` },
          ]}
        />
      ) : (
        <p className="lib-lede">No mail service is set up on this server yet, and no address for mail to come from. Whoever looks after the server sets both up. Your inbox in Vulpes works without it.</p>
      )}
    </SettingsCard>
  );
}
