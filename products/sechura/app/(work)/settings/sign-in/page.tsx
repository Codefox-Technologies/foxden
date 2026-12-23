import { SettingsPage } from "@/components/config/SettingsPage";
import { redirect } from "next/navigation";
import { requirePageActor } from "@/lib/auth/page";
import { configureIdentityProvider, listIdentityProviders, removeIdentityProvider } from "@/lib/auth/identity-providers";
import { isDomainError } from "@/lib/core/errors";
import { withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import type { Actor } from "@/lib/access/actor";
import { signInDoors } from "@/lib/auth/codefox";
import { env } from "@/lib/config/env";
import { KeyRound } from "lucide-react";
import { FormSelect } from "@/components/ui/Select";
import { ICON } from "@/components/ui/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { Field } from "@/packages/brand/react/Form";
import { Input, PasswordInput } from "@/packages/brand/react/inputs";
import { EmptyState } from "@/packages/brand/react/feedback";
import { ServerForm } from "@/components/ui/ServerForm";
import { PendingButton } from "@/components/ui/PendingButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign-in" };

const PATH = "/settings/sign-in";

async function act(fn: (tx: Tx, actor: Actor) => Promise<unknown>, done: string): Promise<{ error: string; reauth?: boolean }> {
  const actor = await requirePageActor(PATH);
  try {
    await withCommandTx((tx) => fn(tx, actor));
  } catch (e) {
    if (!isDomainError(e)) throw e;
    return { error: e.message, reauth: e.code === "reauth_required" };
  }
  redirect(`${PATH}?saved=${done}`);
}

async function saveProvider(form: FormData) {
  "use server";
  const s = (k: string) => String(form.get(k) ?? "").trim();
  return act((tx, actor) => configureIdentityProvider(tx, actor, {
    kind: s("kind") === "entra" ? "entra" : "oidc",
    key: s("key"), label: s("label"), issuer: s("issuer"), tenantId: s("tenantId"),
    clientId: s("clientId"), clientSecret: String(form.get("clientSecret") ?? ""),
    allowedDomains: s("allowedDomains").split(/[\s,]+/).filter(Boolean),
    enabled: form.get("enabled") === "on",
  }), "provider");
}

async function removeProvider(form: FormData) {
  "use server";
  return act((tx, actor) => removeIdentityProvider(tx, actor, String(form.get("key") ?? "")), "removed");
}

/** Dark once this install signs in through Foxden Admin, where sign-in is then set. */
export default async function SignInSettings({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const actor = await requirePageActor(PATH);
  if (actor.principal.role !== "admin") redirect("/");
  if (signInDoors().codefox) redirect("/settings/security");
  const sp = await searchParams;
  const providers = await withReadSnapshot((tx) => listIdentityProviders(tx));
  const redirectBase = `${env().BASE_URL}/api/auth/oidc/<key>/callback`;
  return (
    <SettingsPage className="wl-settings sx-settings" title="Sign-in" description="Single sign-on for the people of this workspace.">
      {sp.saved && <Alert tone="success">Saved.</Alert>}

      <section className="sx-pane" aria-labelledby="wl-sso">
        <header className="sx-pane-head">
          <h2 id="wl-sso" className="sx-pane-title">Single sign-on providers</h2><span className="sx-pane-count">{providers.length}</span>
        </header>
        {!providers.length ? <EmptyState bare headingLevel={3} title="No providers yet" hint="Google and email links are set up separately." /> : (
          <ul className="sx-rows">
            {providers.map((p) => (
              <li key={p.key} className="sx-row" data-lead="">
                <span className="sx-row-icon" aria-hidden><KeyRound {...ICON} /></span>
                <span className="sx-row-main">
                  <span className="sx-row-title">{p.label}</span>
                  <span className="sx-row-meta">{p.kind === "entra" ? "Microsoft Entra ID" : "OIDC"} · key <code>{p.key}</code> · vouches for {p.allowedDomains.join(", ") || "no domains (linked people only)"}</span>
                </span>
                <span className="sx-row-side">
                  {!p.enabled && <span className="sx-pill" data-colour="grey">Disabled</span>}
                  <ServerForm action={removeProvider}>
                    <input type="hidden" name="key" value={p.key} />
                    <PendingButton className="fx-btn fx-btn-ghost fx-btn-sm">Remove</PendingButton>
                  </ServerForm>
                </span>
              </li>
            ))}
          </ul>
        )}
        <ServerForm action={saveProvider} className="wl-form sx-pane-form" aria-labelledby="wl-sso-add">
          <h3 id="wl-sso-add" className="sx-pane-subtitle">Add or update a provider</h3>
          <div className="sx-form-grid">
            <label className="wl-form-q">Kind
              <FormSelect name="kind" label="Kind" defaultValue="oidc" options={[{ id: "oidc", label: "Generic OIDC" }, { id: "entra", label: "Microsoft Entra ID" }]} />
            </label>
            <Field label="Key (used in the callback URL)"><Input id="key" name="key" required pattern="[a-z][a-z0-9_]{0,62}" /></Field>
            <Field label="Button label"><Input id="label" name="label" required maxLength={60} /></Field>
            <Field label="Issuer URL (OIDC only)"><Input id="issuer" name="issuer" type="url" placeholder="https://id.example.com" /></Field>
            <Field label="Directory (tenant) id (Entra only)"><Input id="tenantId" name="tenantId" /></Field>
            <Field label="Client id"><Input id="clientId" name="clientId" required /></Field>
            <Field label="Client secret (leave blank to keep the stored one)"><PasswordInput id="clientSecret" name="clientSecret" autoComplete="off" /></Field>
            <Field label="Domains this provider vouches for (comma-separated)"><Input id="allowedDomains" name="allowedDomains" placeholder="example.com" /></Field>
          </div>
          <label className="sx-check-line"><input type="checkbox" name="enabled" defaultChecked /> Enabled</label>
          <p className="sx-hint">Register the redirect URI <code>{redirectBase}</code> with the provider. Entra also needs the optional <code>xms_edov</code> claim on the ID token, or nobody new can link.</p>
          <div className="wl-row"><PendingButton className="fx-btn fx-btn-primary">Save provider</PendingButton></div>
        </ServerForm>
      </section>
    </SettingsPage>
  );
}
