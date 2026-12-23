import { SettingsPage } from "@/components/config/SettingsPage";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { requirePageActor } from "@/lib/auth/page";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { findClientAccount } from "@/lib/clients/accounts";
import { hasPortalBoard } from "@/lib/clients/board-client";
import { listClientContacts } from "@/lib/clients/contacts";
import { withReadSnapshot } from "@/lib/db/tx";
import { fennecCompanyIdOf } from "@/lib/fennec/link";
import { fennecPeer } from "@/lib/fennec/peer";
import { portalSettings } from "@/lib/portal/auth/settings";
import { EmptyState } from "@/packages/brand/react/feedback";
import { ConfirmSubmit } from "@/components/config/ConfirmSubmit";
import { RenameInPlace } from "@/components/config/RenameInPlace";
import { renameInPlaceAction } from "../../cfg-actions";
import { addContactAction, archiveClientAccountAction, inviteContactAction, setContactActiveAction } from "../actions";
import { CUSTOMERS } from "@/lib/fennec/peer";
import { FennecCompany } from "./fennec-company";
import { Alert } from "@/packages/brand/react/Notice";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { ServerForm } from "@/components/ui/ServerForm";
import { PendingButton } from "@/components/ui/PendingButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "Client account" };

const NOTICES: Record<string, string> = {
  saved: "Saved.", added: "Contact added. Send an invitation when you're ready.", invited: "Invitation sent.",
  deactivated: "Contact deactivated: their portal sessions ended.", reactivated: "Contact reactivated.",
  linked: `Linked to the company in ${CUSTOMERS}.`, unlinked: `Unlinked from ${CUSTOMERS}.`,
};

function broughtNotice(sp: Record<string, string | undefined>): string | null {
  if (sp.brought === undefined) return null;
  const added = Number(sp.brought) || 0, left = Number(sp.left) || 0;
  const said = added === 1 ? "1 contact added." : `${added} contacts added.`;
  return `${said}${added ? " Send an invitation when you're ready." : ""}${left ? ` ${left} left out: already a contact here, or not one plain email address.` : ""}`;
}

export default async function ClientAccountPage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { key } = await params;
  const actor = await requirePageActor(`/settings/clients/${key}`);
  if (!capabilitiesOf(actor).has("config.approve")) notFound();
  const sp = await searchParams;
  const data = await withReadSnapshot(async (tx) => {
    const account = await findClientAccount(tx, actor.principal.workspaceId, key);
    if (!account) return null;
    return {
      account, contacts: await listClientContacts(tx, actor, key), portalOn: (await portalSettings(tx, actor.principal.workspaceId)).enabled,
      seesBoard: await hasPortalBoard(tx, actor.principal.workspaceId, account.id),
      // Asked only while this install is linked to a Fennec.
      fennecCompanyId: fennecPeer() ? await fennecCompanyIdOf(tx, account.id) : null,
    };
  });
  if (!data) notFound();
  const { account, contacts, portalOn, seesBoard, fennecCompanyId } = data;
  const notice = Object.keys(NOTICES).find((k) => sp[k]);
  const brought = broughtNotice(sp);
  return (
    <SettingsPage className="sx-cfg" back={{ href: "/settings/clients", label: "Client accounts" }}
        title={<RenameInPlace value={account.name} label="Client account name" save={renameInPlaceAction.bind(null, "client_account", account.key)} />}
        description={account.archivedAt ? "Archived: its contacts can't sign in to the portal. Restore it to let them back in." : `Key ${account.key}. Records with this account can be shown to its contacts in the client portal.`}
        actions={
          <ServerForm action={archiveClientAccountAction}>
            <input type="hidden" name="key" value={account.key} />
            {account.archivedAt ? (
              <><input type="hidden" name="restore" value="1" /><PendingButton className="fx-btn">Restore account</PendingButton></>
            ) : (
              <ConfirmSubmit className="fx-btn" title={`Archive ${account.name}?`} confirmLabel="Archive and sign them out"
                message="Its contacts are signed out of the portal and can't sign in until you restore it.">Archive account</ConfirmSubmit>
            )}
          </ServerForm>
        }>
      {sp.error && <Alert tone="danger" live="assertive">{sp.error}</Alert>}
      {notice && <Alert tone="success">{NOTICES[notice]}</Alert>}
      {brought && <Alert tone="success">{brought}</Alert>}
      {!actor.recentAuth && <Alert tone="info" role="note" live="off">Changing contacts asks you to <Link href={`/reauth?next=/settings/clients/${key}`}>confirm it&apos;s you</Link> first.</Alert>}
      <section aria-label="Contacts">
        <h2>Contacts</h2>
        {!portalOn && <p className="wl-muted">The client portal is off, so invitations wait until a manager turns it on (<Link href="/settings/portal">Client portal</Link>).</p>}
        {portalOn && !seesBoard && !account.archivedAt && <p className="wl-muted">No board is shown to them yet, so their portal is empty. Open a board, then choose Client portal… in its options.</p>}
        {contacts.length === 0 ? <EmptyState title="No contacts yet" hint="Add the people at this customer who should see their work in the portal." /> : (
          <div className="fx-table-wrap"><table className="fx-table fx-table-stack" aria-label="Contacts">
            <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Sign-in</th><th scope="col"><span className="fx-sr-only">Actions</span></th></tr></thead>
            <tbody>
              {contacts.map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td>{c.email}</td>
                  <td data-label="Sign-in">{c.active ? (c.hasPassword ? "Link or password" : "Emailed link") : "Deactivated"}</td>
                  <td><div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                    {c.active && portalOn && !account.archivedAt && (
                      <ServerForm action={inviteContactAction}><input type="hidden" name="key" value={account.key} /><input type="hidden" name="id" value={c.id} />
                        <PendingButton className="fx-btn fx-btn-sm">Send invitation</PendingButton></ServerForm>
                    )}
                    <ServerForm action={setContactActiveAction}><input type="hidden" name="key" value={account.key} /><input type="hidden" name="id" value={c.id} />
                      {!c.active && <input type="hidden" name="active" value="on" />}
                      <PendingButton className="fx-btn fx-btn-sm fx-btn-ghost">{c.active ? "Deactivate" : "Reactivate"}</PendingButton></ServerForm>
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
        {!account.archivedAt && (
          <ServerForm action={addContactAction} className="sx-share-row" style={{ marginTop: 16 }}>
            <input type="hidden" name="key" value={account.key} />
            <Field label="Name"><Input name="name" required maxLength={200} /></Field>
            <Field label="Email"><Input name="email" type="email" required /></Field>
            <PendingButton className="fx-btn fx-btn-primary">Add contact</PendingButton>
          </ServerForm>
        )}
      </section>
      {fennecPeer() && (
        <Suspense fallback={<section aria-label={`${CUSTOMERS} company`}><h2>{CUSTOMERS} company</h2><p className="wl-muted">Asking {CUSTOMERS}…</p></section>}>
          <FennecCompany viewer={actor} account={{ key: account.key, name: account.name, archived: !!account.archivedAt }} companyId={fennecCompanyId}
            contactEmails={contacts.map((c) => c.email)} query={(sp.company ?? "").trim().slice(0, 200)} people={sp.people === "1"} />
        </Suspense>
      )}
    </SettingsPage>
  );
}
