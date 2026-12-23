import { SettingsPage } from "@/components/config/SettingsPage";
import Link from "next/link";
import { EmptyState } from "@/packages/brand/react/feedback";
import { requirePageActor } from "@/lib/auth/page";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { env } from "@/lib/config/env";
import { withReadSnapshot } from "@/lib/db/tx";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { workspaceBrand } from "@/lib/in-admin";
import { accentTokens, portalLook } from "@/lib/portal/auth/brand";
import { cnameTarget, listPortalHosts, type PortalHostView } from "@/lib/portal/auth/hosts";
import { portalFirmName, portalSettings } from "@/lib/portal/auth/settings";
import { ConfirmSubmit } from "@/components/config/ConfirmSubmit";
import {
  addPortalHostAction, removePortalHostAction, setPortalBrandingAction, setPortalEnabledAction, setPortalLogoAction,
  setPortalPasswordsAction, setPortalPublicBrandAction, setPortalWordsAction, verifyPortalHostAction,
} from "./actions";
import { PortalWordsForm } from "./words-form";
import { Alert } from "@/packages/brand/react/Notice";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { ServerForm } from "@/components/ui/ServerForm";
import { PendingButton } from "@/components/ui/PendingButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "Client portal" };

const NOTICES: Record<string, string> = {
  on: "The client portal is on.", added: "Host added. Point its CNAME here, then verify it.", verified: "Host verified: the portal answers there now.",
  removed: "Host removed: sessions on it ended.", words: "Words saved: clients see them now.",
};

/** Admins only. A custom domain serves the portal only once its CNAME is verified. */
export default async function PortalSettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const actor = await requirePageActor("/settings/portal");
  const sp = await searchParams;
  const head = {
    title: "Client portal",
    description: "Where your clients' contacts sign in to see the work you share with them. Off until you turn it on; what each board shows is set on that board.",
  };
  if (!capabilitiesOf(actor).has("config.approve")) return <SettingsPage className="sx-cfg" {...head}><EmptyState title="Only a manager can change the client portal" hint="Ask a manager if something here needs to change." /></SettingsPage>;
  if (!actor.recentAuth) {
    return <SettingsPage className="sx-cfg" {...head}><p>These settings decide who outside the firm gets in. <Link href="/reauth?next=/settings/portal">Confirm it&apos;s you</Link> to change them.</p></SettingsPage>;
  }
  const { settings, firm, hosts } = await withReadSnapshot(async (tx) => {
    const s = await portalSettings(tx, actor.principal.workspaceId);
    return { settings: s, firm: await portalFirmName(tx, actor.principal.workspaceId, s), hosts: await listPortalHosts(tx, actor) };
  });
  const base = new URL(env().BASE_URL);
  const notice = sp.saved === "off" ? `The client portal is off. ${sp.ended ?? 0} session${sp.ended === "1" ? "" : "s"} ended.` : NOTICES[sp.saved ?? ""] ?? Object.entries(NOTICES).find(([k]) => sp[k])?.[1];
  const tokens = settings.accent ? accentTokens(settings.accent) : null;
  // What the company's brand, from Foxden Admin, fills in where this page sets nothing (`portalLook`).
  const look = portalLook(settings, workspaceBrand());
  const fromCompany = (!settings.accent && look.accent) || (!settings.logo && look.logoUrl);
  return (
    <SettingsPage className="sx-cfg" {...head}>
      {sp.error && !sp.at && <Alert tone="danger" live="assertive">{sp.error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}
      <section className="wl-card" aria-label="Switch">
        <ServerForm action={setPortalEnabledAction} className="sx-share-row">
          <input type="hidden" name="enabled" value={settings.enabled ? "off" : "on"} />
          <p style={{ margin: 0, flex: 1 }}><strong>The portal is {settings.enabled ? "on" : "off"}.</strong> {settings.enabled
            ? <>Contacts sign in at <code>{base.origin}/portal</code>{hosts.some((h) => h.verifiedAt) ? " and your verified domains" : ""}. Turning it off signs every contact out.</>
            : "While off, no contact can sign in and no invitation is sent."}</p>
          {settings.enabled
            ? <ConfirmSubmit className="fx-btn fx-btn-sm" title="Turn the client portal off?" confirmLabel="Turn off and sign everyone out"
                message="Every contact is signed out at once, and nobody can sign in until it is on again.">Turn off and sign everyone out</ConfirmSubmit>
            : <PendingButton className="fx-btn fx-btn-sm fx-btn-primary">Turn on</PendingButton>}
        </ServerForm>
        <ServerForm action={setPortalPasswordsAction} className="sx-share-row">
          <input type="hidden" name="allowed" value={settings.passwordAllowed ? "off" : "on"} />
          <p style={{ margin: 0, flex: 1 }}>Contacts sign in with an emailed link. {settings.passwordAllowed
            ? "They may also set a password (at least 12 characters; 5 wrong tries lock it for 15 minutes)."
            : "Passwords are off."}</p>
          {settings.passwordAllowed
            ? <ConfirmSubmit className="fx-btn fx-btn-sm" title="Turn client passwords off?" confirmLabel="Turn off and remove them"
                message="Every password a contact has set is removed; they sign in with an emailed link instead.">Turn passwords off (removes them)</ConfirmSubmit>
            : <PendingButton className="fx-btn fx-btn-sm">Allow passwords</PendingButton>}
        </ServerForm>
      </section>
      <section className="wl-card" aria-label="Branding">
        <h2>Branding</h2>
        {sp.saved === "branding" && <Alert tone="success">Portal name and accent saved.</Alert>}
        {sp.error && sp.at === "branding" && <Alert tone="danger" live="assertive">{sp.error}</Alert>}
        <ServerForm action={setPortalBrandingAction} className="sx-share-row">
          <Field label="Name clients see"><Input name="displayName" defaultValue={settings.displayName ?? ""} placeholder={firm} maxLength={120} /></Field>
          <Field label="Accent"><Input name="accent" defaultValue={settings.accent ?? ""} placeholder="#3E7A99" pattern="#?[0-9A-Fa-f]{3}([0-9A-Fa-f]{3})?" /></Field>
          {tokens && <span aria-label={`Accent ${tokens.accent}`} title={tokens.accent} style={{ width: 28, height: 28, borderRadius: 6, background: tokens.fill, display: "inline-block" }} />}
          <PendingButton className="fx-btn">Save</PendingButton>
        </ServerForm>
        <p className="wl-muted">Any colour is kept inside the suite&apos;s register (calm, readable, white text passes on it), keeping its hue.</p>
        {fromCompany && <p className="wl-muted">Where no accent or logo is set here, clients see the company&apos;s, set in Foxden Admin.</p>}
        <ServerForm action={setPortalLogoAction} className="sx-share-row">
          {settings.logo && <img src={`/portal/login/logo?h=${settings.logo.sha256}`} alt="Current logo" style={{ maxHeight: 40 }} />}
          <Field label="Logo (PNG, JPEG or WebP, up to 512 KB)"><Input name="logo" type="file" accept="image/png,image/jpeg,image/webp" /></Field>
          <PendingButton className="fx-btn">Upload</PendingButton>
        </ServerForm>
        {settings.logo && (
          <ServerForm action={setPortalLogoAction}><input type="hidden" name="remove" value="1" /><PendingButton className="fx-btn fx-btn-ghost fx-btn-sm">Remove logo</PendingButton></ServerForm>
        )}
        <ServerForm action={setPortalPublicBrandAction} className="sx-share-row">
          <input type="hidden" name="publicBrand" value={settings.publicBrand ? "off" : "on"} />
          <p style={{ margin: 0, flex: 1 }}>{settings.publicBrand
            ? <><strong>Public forms and views wear this brand.</strong> Your name, logo and accent lead them; the product&apos;s byline stays at the foot.</>
            : "Public forms and views wear the product's own look."}</p>
          <PendingButton className={`fx-btn fx-btn-sm${settings.publicBrand ? "" : " fx-btn-primary"}`}>{settings.publicBrand ? "Use the product's look" : "Use this brand on them too"}</PendingButton>
        </ServerForm>
      </section>
      <section className="wl-card" aria-label="Words and emails">
        <h2>Words and emails</h2>
        <p className="wl-muted">What clients call the portal, and what its emails say besides the link. Each board&apos;s own names and words are set on that board.</p>
        <PortalWordsForm words={settings.words} firm={firm} action={setPortalWordsAction} />
      </section>
      <section className="wl-card" aria-label="Custom domains">
        <h2>Custom domains</h2>
        {sp.error && sp.at === "domains" && <Alert tone="danger" live="assertive">{sp.error}</Alert>}
        <p className="wl-muted">Point a CNAME at <code>{cnameTarget()}</code>, add the host here and verify it. Your reverse proxy serves its certificate; links and sign-in cookies use only verified hosts.</p>
        {hosts.length > 0 && (
          <table className="fx-table" aria-label="Custom domains">
            <thead><tr><th scope="col">Host</th><th scope="col">State</th><th scope="col"><span className="fx-sr-only">Actions</span></th></tr></thead>
            <tbody>{hosts.map((h: PortalHostView) => (
              <tr key={h.id}>
                <td><code>{h.host}</code></td>
                <td>{h.verifiedAt ? <>Verified <LocalTime at={h.verifiedAt} zone={false} /></> : h.lastError ?? "Not checked yet"}</td>
                <td><div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {!h.verifiedAt && <ServerForm action={verifyPortalHostAction}><input type="hidden" name="id" value={h.id} /><PendingButton className="fx-btn fx-btn-sm">Verify</PendingButton></ServerForm>}
                  <ServerForm action={removePortalHostAction}><input type="hidden" name="id" value={h.id} /><ConfirmSubmit className="fx-btn fx-btn-sm fx-btn-ghost" title={`Remove ${h.host}?`} confirmLabel="Remove" message="The portal stops answering there, and everyone signed in on it is signed out.">Remove</ConfirmSubmit></ServerForm>
                </div></td>
              </tr>
            ))}</tbody>
          </table>
        )}
        <ServerForm action={addPortalHostAction} className="sx-share-row">
          <Field label="Host"><Input name="host" placeholder="portal.yourfirm.com" required /></Field>
          <PendingButton className="fx-btn">Add host</PendingButton>
        </ServerForm>
      </section>
      <p className="wl-muted"><Link href="/settings/clients">Client accounts and contacts</Link></p>
    </SettingsPage>
  );
}
