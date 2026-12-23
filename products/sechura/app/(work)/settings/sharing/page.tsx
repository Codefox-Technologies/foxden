import { SettingsPage } from "@/components/config/SettingsPage";
import Link from "next/link";
import { requirePageActor } from "@/lib/auth/page";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { withReadSnapshot } from "@/lib/db/tx";
import { listFormLinks } from "@/lib/ui/forms";
import { formRedirectOrigins } from "@/lib/core/views/form-rules";
import { listPublicLinks, publicLinksEnabled } from "@/lib/public/links";
import type { LinkState } from "@/lib/public/scope";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { EmptyState } from "@/packages/brand/react/feedback";
import { ConfirmSubmit } from "@/components/config/ConfirmSubmit";
import { manageFormLinksAction, revokePublicLinkFormAction, setPublicLinksAction } from "../../public-link-actions";
import "../../../sechura-public.css";
import { Alert } from "@/packages/brand/react/Notice";
import { ServerForm } from "@/components/ui/ServerForm";
import { PendingButton } from "@/components/ui/PendingButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sharing" };

const STATE: Record<LinkState, string> = {
  live: "Live", paused: "Paused: the view changed", expired: "Expired", revoked: "Revoked", disabled: "Off",
  view_gone: "View or board gone", no_authority: "Sharer can no longer share it", unshowable: "View can't be shown",
};

/**
 * Admins only. A link on a private board is listed and revocable without its board or view name: those are its
 * owner's alone.
 */
export default async function PublicLinksPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const actor = await requirePageActor("/settings/sharing");
  const sp = await searchParams;
  const head = {
    title: "Sharing",
    description: "Every link anyone can open without signing in. A view's link shows its own rows and visible columns, never comments, files, history or emails.",
  };
  if (!capabilitiesOf(actor).has("config.approve")) return <SettingsPage className="sx-cfg" {...head}><EmptyState title="Only a manager can manage public links" hint="Ask a manager if something here needs to change." /></SettingsPage>;
  const { enabled, links, forms, redirects } = await withReadSnapshot(async (tx) => ({
    forms: await listFormLinks(tx, actor), redirects: await formRedirectOrigins(tx, actor.principal.workspaceId),
    enabled: await publicLinksEnabled(tx, actor.principal.workspaceId), links: await listPublicLinks(tx, actor),
  }));
  return (
    <SettingsPage className="sx-cfg" {...head}>
      {sp.saved === "sites" && <Alert tone="success">Redirect sites saved.</Alert>}
      {sp.saved === "revoked" && <Alert tone="success">Form link revoked.</Alert>}
      {sp.error && <Alert tone="danger" live="assertive">{sp.error}</Alert>}
      {sp.saved === "off" && <Alert tone="success">Public links are off. {sp.revoked ?? 0} link{sp.revoked === "1" ? " was" : "s were"} revoked.</Alert>}
      <section className="wl-card" aria-label="Workspace switch">
        <ServerForm action={setPublicLinksAction} className="sx-share-row sx-links-switch">
          <input type="hidden" name="enabled" value={enabled ? "off" : "on"} />
          <p><strong>Public view links are {enabled ? "on" : "off"}.</strong> {enabled
            ? "Turning them off revokes every view link at once. Form links are managed separately below."
            : "While off, nobody can make or open a view link. Form links are managed separately below."}</p>
          {enabled
            ? <ConfirmSubmit className="fx-btn fx-btn-sm" title="Turn public links off?" confirmLabel="Turn off and revoke all"
                message="Every public view link stops working at once. Turning them on again brings none back.">Turn off and revoke all</ConfirmSubmit>
            : <PendingButton className="fx-btn fx-btn-sm fx-btn-primary">Turn on</PendingButton>}
        </ServerForm>
        {!actor.recentAuth && <p className="sx-share-state">Changing this asks you to <Link href="/reauth?next=/settings/sharing">confirm it&apos;s you</Link> first.</p>}
      </section>
      <section aria-label="Links">
        <h2>Links</h2>
        {links.length === 0 ? <EmptyState title="No public links" hint="Share a view from its board: the share button beside the view's name." /> : (
          <div className="fx-table-wrap"><table className="fx-table fx-table-stack" aria-label="Public links">
            <thead><tr><th scope="col">View</th><th scope="col">Created by</th><th scope="col">Expires</th><th scope="col">Options</th><th scope="col">State</th><th scope="col">Last opened</th><th scope="col"><span className="fx-sr-only">Revoke</span></th></tr></thead>
            <tbody>
              {links.map((l) => (
                <tr key={l.id}>
                  <td>{l.board ? <Link href={`/b/${l.board.key}`}>{l.board.name} · {l.view}</Link> : <span className="wl-muted">On a private board</span>}</td>
                  <td>{l.createdBy} <span className="wl-muted"><LocalTime at={l.createdAt} zone={false} /></span></td>
                  <td data-label="Expires">{l.expiresAt ? <LocalTime at={l.expiresAt} zone={false} /> : "Never"}</td>
                  <td>{[l.hasPassword && "Password", l.allowCsv && "CSV", l.embedded && "Embeddable"].filter(Boolean).join(", ") || <span className="wl-muted">None</span>}</td>
                  <td className="fx-cell-end">{STATE[l.state]}</td>
                  <td data-label="Last opened">{l.lastAccessAt ? <><LocalTime at={l.lastAccessAt} zone={false} /> ({l.accesses})</> : "Never"}</td>
                  <td className="fx-cell-end">
                    <ServerForm action={revokePublicLinkFormAction}>
                      <input type="hidden" name="id" value={l.id} />
                      <ConfirmSubmit className="fx-btn fx-btn-ghost fx-btn-sm" title={`Revoke the link to ${l.view}?`} confirmLabel="Revoke"
                        message="Anyone who has it sees “This link isn't available” from now on. A new link has a new address.">Revoke</ConfirmSubmit>
                    </ServerForm>
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>
      <section aria-label="Public forms">
        <h2>Public forms</h2>
        {!forms.length ? <EmptyState bare headingLevel={3} title="No form has a public link" hint="Publish one from a form view on its board." /> :
          <div className="fx-table-wrap"><table className="fx-table fx-table-stack" aria-label="Public forms">
            <thead><tr>{["Form", "Published by", "Responses", "State", "Last opened", "Action"].map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
            <tbody>{forms.map((l) => <tr key={l.id}>
              <td>{l.board ? <Link href={`/b/${l.board.key}`}>{l.board.name} · {l.view}</Link> : "On a private board"}</td>
              <td>{l.createdBy} <span className="wl-muted"><LocalTime at={l.createdAt} zone={false} /></span></td>
              <td>{l.board ? l.responses : "Private"}</td>
              <td>{l.closed ? "Closed" : "Open"}{l.embedded ? " · Embeddable" : ""}</td>
              <td>{l.lastOpenedAt ? <LocalTime at={l.lastOpenedAt} zone={false} /> : "Never"}</td>
              <td><ServerForm action={manageFormLinksAction}>
                <input type="hidden" name="id" value={l.id} />
                <ConfirmSubmit className="fx-btn fx-btn-ghost fx-btn-sm" title="Revoke this form link?" confirmLabel="Revoke"
                  message="This link and any embedded copies will stop taking responses.">Revoke</ConfirmSubmit>
              </ServerForm></td>
            </tr>)}</tbody>
          </table></div>}
      </section>
      <section aria-label="Form redirects">
        <h2>Form redirects</h2>
        <ServerForm className="sx-settings-form" action={manageFormLinksAction}>
          <label className="wl-form-q">Sites a public form may open after a response
            <textarea name="origins" className="fx-input" rows={4} defaultValue={redirects.join("\n")} placeholder="https://example.com" />
          </label>
          <p className="wl-muted">Use one HTTPS origin per line, up to 20. Leave empty to turn off all form redirects.</p>
          <PendingButton className="fx-btn fx-btn-sm">Save redirect sites</PendingButton>
        </ServerForm>
      </section>
    </SettingsPage>
  );
}
