import { SettingsPage } from "@/components/config/SettingsPage";
import Link from "next/link";
import { requirePageActor } from "@/lib/auth/page";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { listClientAccounts } from "@/lib/clients/accounts";
import { withReadSnapshot } from "@/lib/db/tx";
import { EmptyState } from "@/packages/brand/react/feedback";
import { createClientAccountAction } from "./actions";
import { Alert } from "@/packages/brand/react/Notice";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { ServerForm } from "@/components/ui/ServerForm";
import { PendingButton } from "@/components/ui/PendingButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "Client accounts" };

/** Admins only. */
export default async function ClientAccountsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const actor = await requirePageActor("/settings/clients");
  const sp = await searchParams;
  const head = {
    title: "Client accounts",
    description: "Your customers, as the client portal knows them. A record belongs to at most one account; each account's contacts sign in to the portal and see only what its boards expose to them.",
  };
  if (!capabilitiesOf(actor).has("config.approve")) return <SettingsPage className="sx-cfg" {...head}><EmptyState title="Only a manager can manage client accounts" hint="Ask a manager if something here needs to change." /></SettingsPage>;
  const accounts = await withReadSnapshot((tx) => listClientAccounts(tx, actor, { includeArchived: true }));
  return (
    <SettingsPage className="sx-cfg" {...head}>
      {sp.saved && <Alert tone="success">Saved.</Alert>}
      <section className="wl-card" aria-label="New account">
        <h2>New account</h2>
        <ServerForm action={createClientAccountAction} className="sx-share-row">
          <Field label="Name"><Input name="name" required maxLength={200} placeholder="Acme Ltd" /></Field>
          <Field label="Key" optional><Input name="key" pattern="[a-z][a-z0-9_]{0,62}" placeholder="made from the name" /></Field>
          <PendingButton className="fx-btn fx-btn-primary">Add account</PendingButton>
        </ServerForm>
        <p className="wl-muted">The key names the account in filters, automations and the API (for example <code>client_account = acme</code>). It never changes.</p>
      </section>
      <section aria-label="Accounts">
        <h2>Accounts</h2>
        {accounts.length === 0 ? <EmptyState title="No client accounts yet" hint="Add one above, then add its contacts." /> : (
          <div className="fx-table-wrap"><table className="fx-table fx-table-stack" aria-label="Client accounts">
            <thead><tr><th scope="col">Account</th><th scope="col">Key</th><th scope="col">Contacts</th><th scope="col">State</th></tr></thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.id}>
                  <td><Link href={`/settings/clients/${a.key}`}>{a.name}</Link></td>
                  <td><code>{a.key}</code></td>
                  <td data-label="Contacts">{a.activeContacts}{a.contacts > a.activeContacts ? <span className="wl-muted"> ({a.contacts - a.activeContacts} deactivated)</span> : null}</td>
                  <td className="fx-cell-end">{a.archivedAt ? "Archived" : "Active"}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>
    </SettingsPage>
  );
}
