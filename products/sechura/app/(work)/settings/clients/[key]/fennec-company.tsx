import Link from "next/link";
import type { Actor } from "@/lib/access/actor";
import { ConfirmSubmit } from "@/components/config/ConfirmSubmit";
import { CUSTOMERS, fennecCompany, opensInFennec, searchFennecCompanies } from "@/lib/fennec/peer";
import { peopleAdminUrl } from "@/lib/config/env";
import { noPlaceIn, refusedBy } from "@/lib/people/copy";
import { mailboxKey } from "@/lib/principals/mailbox";
import { CheckboxGroup } from "@/packages/brand/react/Choice";
import { Field } from "@/packages/brand/react/Form";
import { Alert } from "@/packages/brand/react/Notice";
import { Input } from "@/packages/brand/react/inputs";
import { AppRecord } from "@/packages/brand/react/OtherApp";
import { importContactsAction, linkCompanyAction, unlinkCompanyAction } from "../actions";

const SILENT = `${CUSTOMERS} did not answer just now. Reload the page to ask again.`;

/**
 * Behind its own boundary, so a slow answer from Fennec never holds the rest of the page. Nothing of the
 * company is kept here but its id.
 */
export async function FennecCompany({ viewer, account, companyId, contactEmails, query, people }: {
  /** The person looking: Fennec answers only somebody with an account there. */
  viewer: Actor;
  account: { key: string; name: string; archived: boolean };
  /** The linked company's id in Fennec, or null. */
  companyId: string | null;
  /** The account's contacts' addresses, so somebody who is one already is not offered again. */
  contactEmails: string[];
  /** What was typed in the company search. */
  query: string;
  /** The manager asked to see the company's people. */
  people: boolean;
}) {
  const base = `/settings/clients/${account.key}`;
  const noPlace = noPlaceIn(CUSTOMERS, !!peopleAdminUrl());
  const key = <input type="hidden" name="key" value={account.key} />;

  if (!companyId) {
    // An archived account is restored before it is linked, as before it is given contacts.
    if (account.archived) return null;
    const answer = query ? await searchFennecCompanies(viewer, query) : undefined;
    const found = answer?.state === "found" ? answer.companies : [];
    return (
      <section aria-label={`${CUSTOMERS} company`}>
        <h2>{CUSTOMERS} company</h2>
        <p className="wl-muted">Link this account to its company in {CUSTOMERS}. {CUSTOMERS} then shows this client&apos;s open work on the company and its deals, and you can bring the company&apos;s people in as contacts.</p>
        <form method="get" action={base} className="sx-share-row">
          <Field label="Company name"><Input name="company" defaultValue={query} required maxLength={200} /></Field>
          <button className="fx-btn" type="submit">Search {CUSTOMERS}</button>
        </form>
        {answer === null && <Alert tone="warning">{SILENT}</Alert>}
      {answer?.state === "refused" && <Alert tone="warning">{refusedBy(CUSTOMERS)}</Alert>}
        {answer?.state === "no_access" && <p className="wl-muted">{noPlace}</p>}
        {answer?.state === "found" && found.length === 0 && <p className="wl-muted">No company in {CUSTOMERS} has that in its name.</p>}
        {found.length > 0 && (
          <div className="fx-table-wrap"><table className="fx-table fx-table-stack" aria-label={`Companies in ${CUSTOMERS}`}>
            <thead><tr><th scope="col">Name</th><th scope="col">Website</th><th scope="col">Region</th><th scope="col"><span className="fx-sr-only">Actions</span></th></tr></thead>
            <tbody>
              {found.map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td data-label="Website">{c.website ?? ""}</td>
                  <td data-label="Region">{c.location ?? ""}</td>
                  <td>
                    <form action={linkCompanyAction}>{key}<input type="hidden" name="company" value={c.id} />
                      <button className="fx-btn fx-btn-sm" type="submit">Link</button></form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>
    );
  }

  const answer = await fennecCompany(viewer, companyId, people);
  const company = answer?.state === "found" ? answer.company : null;
  const has = new Set(contactEmails.map(mailboxKey));
  const fresh = answer?.state === "found" ? answer.people.filter((p) => !has.has(mailboxKey(p.email))) : [];
  return (
    <section aria-label={`${CUSTOMERS} company`}>
      <h2>{CUSTOMERS} company</h2>
      {answer === null && <Alert tone="warning">{SILENT}</Alert>}
      {answer?.state === "refused" && <Alert tone="warning">{refusedBy(CUSTOMERS)}</Alert>}
      {answer?.state === "no_access" && <p className="wl-muted">This account is linked to a company in {CUSTOMERS}. {noPlace}</p>}
      {answer?.state === "gone" && <Alert tone="warning">This company is no longer in {CUSTOMERS}. Unlink it, then link the company it became.</Alert>}
      {company && (
        <>
          <AppRecord app="fennec" place={false} name={company.name} href={opensInFennec(company.url) ? company.url : null} />
          <p className="wl-muted">Its name and details are kept in {CUSTOMERS}. {CUSTOMERS} shows this client&apos;s open work on the company and its deals.</p>
        </>
      )}
      <div className="sx-share-row">
        {company && !account.archived && !people && <Link className="fx-btn" href={`${base}?people=1`}>Bring in contacts</Link>}
        <form action={unlinkCompanyAction}>{key}
          <ConfirmSubmit className="fx-btn fx-btn-ghost" title={`Unlink ${account.name} from ${CUSTOMERS}?`} confirmLabel="Unlink"
            message={`${CUSTOMERS} stops showing this client's work. Contacts you brought in stay.`}>Unlink</ConfirmSubmit>
        </form>
      </div>
      {company && people && !account.archived && (fresh.length === 0 ? (
        <p className="wl-muted">Everyone {CUSTOMERS} has at {company.name} with an email address is already a contact here.</p>
      ) : (
        <form action={importContactsAction} style={{ marginTop: 16 }}>{key}
          <CheckboxGroup name="contact" legend={`People at ${company.name} in ${CUSTOMERS}`}
            hint="Choose who to add as a contact of this account. They are added, not invited: send each an invitation when you're ready."
            options={fresh.map((p) => ({ value: p.contactId, label: p.name, description: p.email }))} />
          {answer?.state === "found" && answer.more && <p className="wl-muted">{CUSTOMERS} has more people at this company than are listed here.</p>}
          <div className="sx-share-row" style={{ marginTop: 16 }}>
            <button className="fx-btn fx-btn-primary" type="submit">Add as contacts</button>
            <Link className="fx-btn fx-btn-ghost" href={base}>Cancel</Link>
          </div>
        </form>
      ))}
    </section>
  );
}
