import { SettingsPage } from "@/components/config/SettingsPage";
import { requirePageActor } from "@/lib/auth/page";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { listInboundEndpoints, listSecretAccess } from "@/lib/cfg/secrets";
import { withReadSnapshot } from "@/lib/db/tx";
import { listInboundEvents } from "@/lib/inbound/events";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { CopyField } from "@/packages/brand/react/copy";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Mailboxes } from "./Mailboxes";
import { InboundForm } from "../InboundForm";
import { CfgItem } from "@/components/config/CfgItem";
import { Webhook } from "lucide-react";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";

export const dynamic = "force-dynamic";
export const metadata = { title: "Mail and webhooks" };

const KIND: Record<string, string> = {
  outbound_destination: "destination key", outbound_master: "all destination keys", webhook_endpoint: "endpoint secret",
  mailbox_password: "mailbox password", mailgun_key: "Mailgun key", agent_webhook: "agent webhook secret",
};

/** Admins only. A secret is shown once; every reveal and rotation is audited. */
export default async function WebhooksPage() {
  const actor = await requirePageActor("/settings/webhooks");
  if (!capabilitiesOf(actor).has("config.approve")) {
    return <SettingsPage className="sx-cfg" title="Mail and webhooks"><EmptyState title="Only a manager can manage these" hint="Ask a manager if something here needs to change." /></SettingsPage>;
  }
  const data = await withReadSnapshot(async (tx) => {
    const endpoints = (await listInboundEndpoints(tx, actor)).filter((e) => e.kind === "webhook");
    const events = new Map<string, Awaited<ReturnType<typeof listInboundEvents>>>();
    for (const e of endpoints) events.set(e.id, (await listInboundEvents(tx, actor, { channel: e.key, limit: 10 })).filter((x) => x.source === "webhook"));
    return { endpoints, events, audit: await listSecretAccess(tx, actor, { limit: 30 }) };
  });
  return (
    <SettingsPage className="sx-cfg" title="Mail and webhooks"
        description="An email or a call from another system can start an automation, and each call an automation makes is signed for the site it goes to.">
      <Mailboxes actor={actor} />
      <section aria-label="Webhooks in" className="sx-cfg-section">
        <h2>Webhooks in</h2>
        {data.endpoints.length === 0 && <EmptyState title="No endpoints yet" hint="Create one, give the sender its URL and secret." />}
        {data.endpoints.map((e) => (
          <CfgItem key={e.id} as="article" level={3} label={`Endpoint ${e.name}`} icon={Webhook} title={e.name}
            tags={[e.key, e.enabled ? "enabled" : "disabled"]}
            actions={<>
              <InboundForm action="rotate_webhook" label={`Rotate ${e.name}'s secret`} submit="Rotate secret" hidden={{ id: e.id }} inline />
              <InboundForm action={e.enabled ? "disable" : "enable"} label={`${e.enabled ? "Disable" : "Enable"} ${e.name}`} submit={e.enabled ? "Disable" : "Enable"} hidden={{ id: e.id }} inline ghost />
            </>}>
            {e.url && <CopyField value={e.url} label="Endpoint URL" />}
            <details className="sx-cfg-item-more">
              <summary>Recent events ({(data.events.get(e.id) ?? []).length})</summary>
              {(data.events.get(e.id) ?? []).length === 0 ? <EmptyState bare headingLevel={3} title="Nothing received in the last 30 days" /> : (
                <List className="sx-cfg-list">
                  {(data.events.get(e.id) ?? []).map((ev) => (
                    <li key={ev.id} className="fx-list-item">
                      <div className="fx-list-body">
                        <span><LocalTime at={ev.receivedAt} zone={false} /> <span className="wl-mono wl-muted">{ev.externalId}</span></span>
                        <pre className="wl-mono wl-muted" style={{ whiteSpace: "pre-wrap", maxHeight: 160, overflow: "auto" }}>{JSON.stringify((ev.payload as { body?: unknown })?.body ?? ev.payload, null, 2).slice(0, 4000)}</pre>
                      </div>
                    </li>
                  ))}
                </List>
              )}
            </details>
          </CfgItem>
        ))}
        <div className="sx-cfg-new">
          <h3>New endpoint</h3>
          <InboundForm action="create_webhook" label="New endpoint" submit="Create endpoint">
            <Field label="Name"><Input name="name" required maxLength={200} placeholder="ERP orders" /></Field>
            <Field label="Key (automations name it)" optional><Input name="key" pattern="[a-z][a-z0-9_]{0,62}" placeholder="made from the name" /></Field>
          </InboundForm>
        </div>
      </section>
      <section aria-label="Outbound signing" className="sx-cfg-section">
        <h2>Webhooks out</h2>
        <p className="sx-section-note">Each destination gets its own key, so one receiver can&apos;t forge deliveries to another. Reveal it for the receiver&apos;s operator; every reveal is recorded below.</p>
        <InboundForm action="reveal_destination" label="Reveal a destination's signing key" submit="Reveal key">
          <Field label="Destination URL"><Input name="url" type="url" required placeholder="https://erp.example.com/hooks/sechura" /></Field>
        </InboundForm>
        <InboundForm action="rotate_master" label="Rotate every destination's key" submit="Rotate all keys">
          <label className="wl-row"><input type="checkbox" name="confirm" /> Every receiver stops accepting deliveries until it has its new key</label>
        </InboundForm>
      </section>
      <section aria-label="Secret access" className="sx-cfg-section">
        <h2>Secret access</h2>
        {data.audit.length === 0 ? <EmptyState bare headingLevel={3} title="No secret has been revealed or rotated" /> : (
          <List className="sx-cfg-list">
            {data.audit.map((a, i) => (
              <ListItem key={i} title={`${a.actor} ${a.action === "reveal" ? "revealed" : a.action === "rotate" ? "rotated" : a.action === "create" ? "created" : "set"} the ${KIND[a.kind] ?? a.kind}`} sub={a.subject} meta={<LocalTime at={a.at} zone={false} />} />
            ))}
          </List>
        )}
      </section>
    </SettingsPage>
  );
}
