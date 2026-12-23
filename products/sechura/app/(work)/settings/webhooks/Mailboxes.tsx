import type { Actor } from "@/lib/access/actor";
import { listInboundEndpoints, mailgunKeyStatus } from "@/lib/cfg/secrets";
import { withReadSnapshot } from "@/lib/db/tx";
import { listInboundEvents } from "@/lib/inbound/events";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { CopyField } from "@/packages/brand/react/copy";
import { EmptyState } from "@/packages/brand/react/feedback";
import { InboundForm } from "../InboundForm";
import { CfgItem } from "@/components/config/CfgItem";
import { Mail } from "lucide-react";
import { Field } from "@/packages/brand/react/Form";
import { Input, PasswordInput } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";

type Imap = { host?: string; port?: number; secure?: boolean; user?: string };

function ImapFields({ imap, editing }: { imap?: Imap; editing: boolean }) {
  return (
    <fieldset className="wl-form-set"><legend>IMAP </legend>
      <Field label="Host"><Input name="host" defaultValue={imap?.host ?? ""} placeholder="imap.example.com" /></Field>
      <div className="wl-row">
        <label className="wl-row">Port<input className="fx-input fx-input-sm" name="port" type="number" min={1} max={65535} defaultValue={imap?.port ?? 993} /></label>
        <label className="wl-row"><input type="checkbox" name="secure" defaultChecked={imap?.secure ?? true} /> TLS</label>
      </div>
      <Field label="User"><Input name="user" defaultValue={imap?.user ?? ""} autoComplete="off" /></Field>
      <Field label={<>Password{editing ? " (blank keeps the stored one while the host, port, TLS and user stay the same)" : ""}</>}><PasswordInput name="password" autoComplete="new-password" /></Field>
    </fieldset>
  );
}

/** A password or key is stored boxed and never shown again. */
export async function Mailboxes({ actor }: { actor: Actor }) {
  const { mailboxes, events, mailgun } = await withReadSnapshot(async (tx) => {
    const mailboxes = (await listInboundEndpoints(tx, actor)).filter((e) => e.kind === "mailbox");
    const events = new Map<string, Awaited<ReturnType<typeof listInboundEvents>>>();
    for (const m of mailboxes) events.set(m.id, (await listInboundEvents(tx, actor, { channel: m.key, limit: 10 })).filter((x) => x.source === "email"));
    return { mailboxes, events, mailgun: await mailgunKeyStatus(tx, actor) };
  });
  const intake = mailgun.intake;
  return (
    <section id="mail" aria-labelledby="in-mail" className="sx-cfg-section">
      <h2 id="in-mail">Mailboxes</h2>
      <p className="sx-section-note">{intake === "imap" ? "This server checks each mailbox itself." : intake === "mailgun" ? "Mailgun hands each message to this server." : "Incoming mail is off on this server; whoever runs it can turn it on."}</p>
      {mailboxes.length === 0 && <EmptyState title="No mailboxes yet" hint="Add one, then pick it in an automation: when an email arrives, create a record." />}
      {mailboxes.map((m) => {
        const imap = (m.config as { imap?: Imap }).imap;
        return (
          <CfgItem key={m.id} as="article" level={3} label={`Mailbox ${m.name}`} icon={Mail} title={m.name}
            tags={[m.key, m.enabled ? "enabled" : "disabled"]}
            summary={imap ? `IMAP ${imap.user}@${imap.host}:${imap.port}${m.hasSecret ? ", password stored" : ""}` : "No IMAP: Mailgun posts its mail here."}
            actions={<InboundForm action={m.enabled ? "disable" : "enable"} label={`${m.enabled ? "Disable" : "Enable"} ${m.name}`} submit={m.enabled ? "Disable" : "Enable"} hidden={{ id: m.id }} inline ghost />}
            editLabel="Settings"
            edit={
              <InboundForm action="update_mailbox" label={`Settings for ${m.name}`} submit="Save mailbox" hidden={{ id: m.id }}>
                <Field label="Name"><Input name="name" defaultValue={m.name} maxLength={200} /></Field>
                {(imap || intake !== "mailgun") && <ImapFields imap={imap} editing />}
              </InboundForm>
            }>
            {intake === "mailgun" && m.url && <CopyField value={m.url} label="Mailgun route URL" />}
            <details className="sx-cfg-item-more">
              <summary>Recent mail ({(events.get(m.id) ?? []).length})</summary>
              {(events.get(m.id) ?? []).length === 0 ? <EmptyState bare headingLevel={3} title="Nothing received in the last 30 days" /> : (
                <List className="sx-cfg-list">
                  {(events.get(m.id) ?? []).map((ev) => {
                    const p = ev.payload as { from?: { address?: string }; subject?: string };
                    return <ListItem key={ev.id} title={p.subject || "(no subject)"} sub={p.from?.address ?? "Unknown sender"} meta={<LocalTime at={ev.receivedAt} zone={false} />} />;
                  })}
                </List>
              )}
            </details>
          </CfgItem>
        );
      })}
      <details className="sx-cfg-item-more">
        <summary>New mailbox</summary>
        <InboundForm action="create_mailbox" label="New mailbox" submit="Create mailbox">
          <Field label="Name"><Input name="name" required maxLength={200} placeholder="Service desk" /></Field>
          <Field label="Key (automations name it)" optional><Input name="key" pattern="[a-z][a-z0-9_]{0,62}" placeholder="made from the name" /></Field>
          {intake !== "mailgun" && <ImapFields editing={false} />}
        </InboundForm>
      </details>
      {intake === "mailgun" && (
        <div>
          <p className="sx-section-note">Mailgun signing key: {mailgun.source === "app" ? <>stored here (set <LocalTime at={mailgun.updatedAt!} zone={false} />)</> : mailgun.source === "environment" ? "from the server's settings" : "not set"}.</p>
          <InboundForm action="set_mailgun_key" label="Set the Mailgun signing key" submit="Store key">
            <Field label="Webhook signing key"><PasswordInput name="mailgunKey" required minLength={16} autoComplete="off" /></Field>
          </InboundForm>
          {mailgun.source === "app" && <InboundForm action="clear_mailgun_key" label="Clear the stored Mailgun key" submit="Clear stored key" inline ghost />}
        </div>
      )}
    </section>
  );
}
