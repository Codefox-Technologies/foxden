import { MAILBOX_KEYS } from "@codefox/shared/contracts/config-state.ts";
import { Chip } from "@brand/react/controls";
import { CopyField } from "@brand/react/copy";
import { Field } from "@brand/react/Form";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { Icon } from "@brand/react/icons";
import { Input, PasswordInput } from "@brand/react/inputs";
import { ServerOpDialog } from "@/components/server-op";
import type { ConfigKey } from "@/modules/server-control/readers";

/** Mailgun sends the whole email only to an address that ends in `/mime`. */
const RECEIVE_PATH = "/api/email/inbound/mailgun/mime";
const [DOMAIN_KEY, SIGNING_KEY] = MAILBOX_KEYS;

export function hasMailbox(keys: readonly ConfigKey[]): boolean {
  return MAILBOX_KEYS.every((key) => keys.some((row) => row.key === key));
}

/**
 * It says it works only once an email has really arrived (`arrived`, the product's own word): every step
 * before that can be right here and wrong there.
 */
export function MailboxSection({ product, origin, keys, arrived, canSend, canSet }: {
  product: { id: string; name: string };
  /** Where the product is reached, or null when Admin has no address for it. */
  origin: string | null;
  keys: readonly ConfigKey[];
  arrived: boolean;
  canSend: boolean;
  canSet: boolean;
}) {
  const held = MAILBOX_KEYS.filter((key) => keys.find((row) => row.key === key)?.set).length;
  const on = held === MAILBOX_KEYS.length;
  const state = on ? (arrived ? "works" : "waiting") : held === 0 ? "off" : "partial";
  const channels = origin && <a className="admin-text-link" href={`${origin}/channels`}>Channels in {product.name}</a>;
  return (
    <SettingsGroup title="Support by email" description="Email customers send to your support address becomes a conversation, and your answer goes back as an email.">
      <SettingsRow
        icon={<Icon name="mail" />}
        label="Receive support email"
        hint={<>
          {state === "works" && <>Working: email has arrived. Each channel has an address of its own, on {channels ?? "Channels"}.</>}
          {state === "waiting" && <>Set up, and no email has arrived yet. Send one to a channel&apos;s address, which is on {channels ?? "Channels"}, then forward your support address to it.</>}
          {state === "partial" && "Only one of its two values is saved, so no email is received. Save both."}
          {state === "off" && "Not set up. It takes an unused name under your domain and a Mailgun account."}
          {on && !canSend && " Answers cannot go back until Email is set up on Connections."}
        </>}
      >
        <span className="inline-flex flex-wrap items-center justify-end gap-2">
          <Chip tone={state === "works" ? "success" : state === "off" ? "neutral" : "warning"}>{{ works: "Working", waiting: "Waiting for the first email", partial: "Incomplete", off: "Not set up" }[state]}</Chip>
          {canSet && (
            <ServerOpDialog
              settings={{ product: product.id, keys: MAILBOX_KEYS }}
              trigger={on ? "Change" : "Set up"}
              variant={on ? "secondary" : "primary"}
              title="Receive support email"
              description={`Three steps at Mailgun, then two values here. ${product.name} restarts to use them, which cuts people off for a minute or two.`}
              done={`Saved. ${product.name} is back: send an email to a channel's address to try it.`}
              submit="Save and restart"
            >
              <ol className="grid list-decimal gap-2 ps-5">
                <li>Choose a name under your domain that is used for nothing else, such as in.company.com, and add it in Mailgun.</li>
                <li>Add the mail (MX) records Mailgun shows for it where your domain is managed.</li>
                <li>
                  In Mailgun, add a route for that name that forwards to this address:
                  <span className="mt-2 block">{origin ? <CopyField label="Address to forward to" value={`${origin}${RECEIVE_PATH}`} /> : <span className="fx-hint">{product.name}&apos;s address, followed by {RECEIVE_PATH}</span>}</span>
                </li>
              </ol>
              <Field label="The name you chose"><Input name={DOMAIN_KEY} placeholder="in.company.com" autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} required /></Field>
              <Field label="Mailgun's HTTP webhook signing key" hint="In Mailgun, under your account's API security. It is never shown again."><PasswordInput name={SIGNING_KEY} autoComplete="off" required /></Field>
            </ServerOpDialog>
          )}
        </span>
      </SettingsRow>
    </SettingsGroup>
  );
}
